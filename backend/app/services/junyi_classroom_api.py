"""Junyi classroom API client: read one teacher's classes with their consent (#4109).

Replaces the BigQuery source of the class import when
``settings.junyi_class_import_source == "api"``. The teacher approves the read
on Junyi (OAuth Authorization Code + PKCE S256), and Junyi hands back a
10-minute access token that only reaches the classes that teacher created.
There is no refresh token: once it expires the teacher has to approve again.

Contract: junyiacademy/junyiacademy ``doc/oauth_server/classroom_api.md``.

Where the state lives: Cloud Run runs several instances, so nothing can be kept
in process memory between requests. The PKCE verifier and later the access
token travel through the teacher's browser inside a sealed (Fernet: AES +
HMAC) blob that only this backend can open. The blob is bound to one LingoLeap
user, one school and one purpose, and carries its own expiry. The browser never
sees the verifier or the token in the clear.

Class ids: BigQuery and the API name the same Datastore key differently.
``stored_class_id`` converts the API form to the form already stored in
``classrooms.junyi_class_id``, so a class imported through either source is
recognised by the other.
"""

import base64
import hashlib
import hmac
import json
import logging
import secrets
import time
from dataclasses import dataclass
from urllib.parse import quote, urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from ..config import settings
from .junyi_bigquery_client import (
    JunyiClassStudentImportRow,
    JunyiClassSummaryRow,
    teacher_user_id_key,
)

logger = logging.getLogger(__name__)

CLASSROOM_PATH = "/api/v2/external/classroom"
CLASSROOM_SCOPE = "my:classroom.read"
STUDENT_PAGE_SIZE = 200
# Junyi keeps its consent page valid for 10 minutes; leave room to log in first.
PENDING_TTL_SECONDS = 15 * 60

_PURPOSE_PENDING = "pending"
_PURPOSE_IMPORT = "import"
_STORED_CLASS_ID_MAX_LENGTH = 64  # classrooms.junyi_class_id is String(64)


class JunyiApiUnavailable(Exception):
    """Junyi could not be reached or answered with something unexpected."""


class JunyiAuthorizationError(Exception):
    """The teacher has to approve again. ``str(exc)`` is shown to the teacher."""


REAUTHORIZE_MESSAGE = "均一授權已失效或超過 10 分鐘，請重新授權後再匯入"
_CLASS_GONE_MESSAGE = "選取的班級有些已經不在均一上，沒有匯入任何班級。請重新授權後再選一次"


# ---------------------------------------------------------------------------
# Class id conversion
# ---------------------------------------------------------------------------


def _read_varint(data: bytes, pos: int) -> tuple[int, int]:
    value = shift = 0
    while True:
        byte = data[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, pos
        shift += 7


def _read_bytes(data: bytes, pos: int) -> tuple[bytes, int]:
    length, pos = _read_varint(data, pos)
    if pos + length > len(data):
        raise ValueError("truncated field")
    return data[pos:pos + length], pos + length


def _datastore_key_path(classroom_id: str) -> str:
    """Decode a legacy urlsafe Datastore key to BigQuery's ``__key__.path`` text,
    e.g. ``"StudentList", 5629499534213120``.

    The key is a serialized protobuf ``Reference``: field 13 is the app id and
    field 14 the path, whose elements are groups of type (2), id (3), name (4).
    Anything else raises ValueError: guessing an id would create a duplicate
    class.
    """
    try:
        data = base64.b64decode(
            classroom_id + "=" * (-len(classroom_id) % 4), altchars=b"-_", validate=True
        )
        path = None
        pos = 0
        while pos < len(data):
            tag, pos = _read_varint(data, pos)
            if tag not in (13 << 3 | 2, 14 << 3 | 2):
                raise ValueError(f"unexpected key field {tag}")
            field, pos = _read_bytes(data, pos)
            if tag == 14 << 3 | 2:
                path = field
        if not path:
            raise ValueError("key has no path")

        parts: list[str] = []
        pos = 0
        while pos < len(path):
            if path[pos:pos + 2] != b"\x0b\x12":  # group start, then the kind
                raise ValueError("unexpected path element")
            kind, pos = _read_bytes(path, pos + 2)
            id_tag, pos = path[pos], pos + 1
            if id_tag == 0x18:
                number, pos = _read_varint(path, pos)
                identifier = str(number)
            elif id_tag == 0x22:
                name, pos = _read_bytes(path, pos)
                identifier = f'"{name.decode()}"'
            else:
                raise ValueError("path element has no id")
            if path[pos] != 0x0C:  # group end
                raise ValueError("unexpected path element")
            pos += 1
            parts += [f'"{kind.decode()}"', identifier]
        return ", ".join(parts)
    except IndexError as exc:
        raise ValueError("truncated key") from exc


def stored_class_id(classroom_id: str) -> str:
    """The ``classrooms.junyi_class_id`` value for an API ``classroomId``.

    Normally identical to BigQuery's ``class_id``. Some old classes have a
    parent key, which makes that text longer than the column. Those get
    a SHA-256 of the text instead (224 bits kept), so the same class always
    maps to the same value.
    """
    path = _datastore_key_path(classroom_id)
    if len(path) <= _STORED_CLASS_ID_MAX_LENGTH:
        return path
    return f"sha256:{hashlib.sha256(path.encode()).hexdigest()[:56]}"


# ---------------------------------------------------------------------------
# Sealed state
# ---------------------------------------------------------------------------


def _fernet() -> Fernet:
    key = HKDF(
        algorithm=hashes.SHA256(), length=32, salt=None, info=b"junyi-classroom-import/v1"
    ).derive(settings.jwt_secret_key.encode())
    return Fernet(base64.urlsafe_b64encode(key))


def _seal(purpose: str, user_id: int, school_id: int, ttl_seconds: int, data: dict) -> str:
    payload = {
        "purpose": purpose,
        "user_id": user_id,
        "school_id": school_id,
        "expires_at": time.time() + ttl_seconds,
        "data": data,
    }
    return _fernet().encrypt(json.dumps(payload).encode()).decode()


def _unseal(purpose: str, sealed: str, user_id: int, school_id: int) -> dict:
    try:
        payload = json.loads(_fernet().decrypt(sealed.encode()))
    except InvalidToken as exc:
        raise JunyiAuthorizationError(REAUTHORIZE_MESSAGE) from exc
    if (
        payload["purpose"] != purpose
        or payload["user_id"] != user_id
        or payload["school_id"] != school_id
        or payload["expires_at"] <= time.time()
    ):
        raise JunyiAuthorizationError(REAUTHORIZE_MESSAGE)
    return payload["data"]


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------


def _issuer() -> str:
    return settings.junyi_sso_base_url.rstrip("/")


def _send(http: httpx.Client, method: str, path: str, **kwargs) -> httpx.Response:
    try:
        return http.request(method, f"{_issuer()}{path}", **kwargs)
    except httpx.RequestError as exc:
        # Only the type: the exception text can carry the request URL.
        logger.error("junyi_classroom_api: %s failed: %s", path.split("?")[0], type(exc).__name__)
        raise JunyiApiUnavailable from exc


def _get(http: httpx.Client, access_token: str, path: str, params: dict | None = None) -> dict:
    resp = _send(http, "GET", path, params=params, headers={"Authorization": f"Bearer {access_token}"})
    if resp.status_code in (401, 403):
        raise JunyiAuthorizationError(REAUTHORIZE_MESSAGE)
    # The class was deleted while importing. Junyi's other 404, when the whole
    # API is switched off, has no JSON body and counts as an outage.
    if resp.status_code == 404 and "STUDENTLIST_NOT_FOUND" in resp.text:
        raise JunyiAuthorizationError(_CLASS_GONE_MESSAGE)
    if resp.status_code != 200:
        logger.error("junyi_classroom_api: unexpected status %s from classroom API", resp.status_code)
        raise JunyiApiUnavailable
    try:
        return resp.json()["data"]
    except (KeyError, TypeError, ValueError) as exc:
        logger.error("junyi_classroom_api: malformed classroom API response")
        raise JunyiApiUnavailable from exc


def _revoke(http: httpx.Client, access_token: str) -> None:
    """Best effort: a failed revoke must not undo an import, and the token
    expires within 10 minutes anyway. Logged so failures are visible."""
    try:
        resp = _send(
            http,
            "POST",
            "/oauth2/revoke",
            data={"client_id": settings.junyi_oauth_client_id, "token": access_token},
        )
    except JunyiApiUnavailable:
        return
    if resp.status_code != 200:
        logger.error("junyi_classroom_api: revoke returned status %s", resp.status_code)


@dataclass
class _Classroom:
    classroom_id: str
    summary: JunyiClassSummaryRow


def _list_classrooms(http: httpx.Client, access_token: str, junyi_identity_id: str) -> list[_Classroom]:
    data = _get(http, access_token, CLASSROOM_PATH)
    try:
        if data["teacher"]["userId"] != junyi_identity_id:
            raise JunyiAuthorizationError(
                "你在均一授權的帳號，和這個 LingoLeap 帳號連結的均一帳號不同。"
                "請在均一登出後，改用連結的帳號重新授權"
            )
        return [
            _Classroom(
                classroom_id=item["classroomId"],
                summary=JunyiClassSummaryRow(
                    junyi_class_id=stored_class_id(item["classroomId"]),
                    class_name=item["name"] or f"均一班級 {item['code'] or ''}".strip(),
                    class_code=item["code"],
                    student_count=item["studentCount"],
                ),
            )
            for item in data["classrooms"]
        ]
    except (KeyError, TypeError, ValueError) as exc:
        logger.error("junyi_classroom_api: malformed classroom list: %s", type(exc).__name__)
        raise JunyiApiUnavailable from exc


def _read_students(http: httpx.Client, access_token: str, classroom: _Classroom) -> list[JunyiClassStudentImportRow]:
    path = f"{CLASSROOM_PATH}/{quote(classroom.classroom_id, safe='')}/student"
    rows: list[JunyiClassStudentImportRow] = []
    cursor = None
    while True:
        params = {"limit": STUDENT_PAGE_SIZE}
        if cursor is not None:
            params["cursor"] = cursor
        page = _get(http, access_token, path, params)
        try:
            rows += [
                JunyiClassStudentImportRow(
                    junyi_class_id=classroom.summary.junyi_class_id,
                    class_name=classroom.summary.class_name,
                    class_code=classroom.summary.class_code,
                    student_user_id=teacher_user_id_key(student["userId"]),
                    display_name=student["displayName"],
                    student_email=None,
                )
                for student in page["students"]
                if student["userId"]  # null: Junyi says never to create these
            ]
            next_cursor = page["nextCursor"]
        except (KeyError, TypeError) as exc:
            logger.error("junyi_classroom_api: malformed student page")
            raise JunyiApiUnavailable from exc
        # A page may hold fewer than `limit` students; only null means the end.
        if next_cursor is None:
            return rows
        if next_cursor == cursor:
            logger.error("junyi_classroom_api: student cursor did not advance")
            raise JunyiApiUnavailable
        cursor = next_cursor


# ---------------------------------------------------------------------------
# The three steps of an import
# ---------------------------------------------------------------------------


def start_authorization(user_id: int, school_id: int) -> dict:
    """Step 1: where to send the teacher, plus the sealed state to bring back."""
    verifier = secrets.token_urlsafe(48)
    state = secrets.token_urlsafe(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    query = urlencode(
        {
            "response_type": "code",
            "client_id": settings.junyi_oauth_client_id,
            "redirect_uri": settings.junyi_oauth_redirect_uri,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "resource": f"{_issuer()}{CLASSROOM_PATH}",
            "scope": CLASSROOM_SCOPE,
            "state": state,
        }
    )
    return {
        "authorization_url": f"{_issuer()}/oauth2/authorize?{query}",
        "pending": _seal(
            _PURPOSE_PENDING, user_id, school_id, PENDING_TTL_SECONDS, {"verifier": verifier, "state": state}
        ),
    }


def complete_authorization(
    http: httpx.Client,
    *,
    user_id: int,
    school_id: int,
    junyi_identity_id: str,
    pending: str,
    code: str,
    state: str,
    iss: str,
) -> tuple[list[JunyiClassSummaryRow], str | None]:
    """Step 2: swap the code for a token and list the teacher's classes.

    Returns the classes and the sealed import session, or None as the session
    when there is nothing to import (the token is then already revoked).
    """
    data = _unseal(_PURPOSE_PENDING, pending, user_id, school_id)
    if not hmac.compare_digest(state.encode(), data["state"].encode()) or iss != _issuer():
        raise JunyiAuthorizationError("均一授權驗證失敗，請重新授權")

    resp = _send(
        http,
        "POST",
        "/oauth2/token",
        data={
            "grant_type": "authorization_code",
            "client_id": settings.junyi_oauth_client_id,
            "code": code,
            "redirect_uri": settings.junyi_oauth_redirect_uri,
            "code_verifier": data["verifier"],
            "resource": f"{_issuer()}{CLASSROOM_PATH}",
        },
    )
    if resp.status_code in (400, 401):
        logger.warning("junyi_classroom_api: code exchange rejected with status %s", resp.status_code)
        raise JunyiAuthorizationError(REAUTHORIZE_MESSAGE)
    if resp.status_code != 200:
        logger.error("junyi_classroom_api: unexpected status %s from token endpoint", resp.status_code)
        raise JunyiApiUnavailable
    try:
        body = resp.json()
        access_token = body["access_token"]
        expires_in = int(body["expires_in"])
    except (KeyError, TypeError, ValueError) as exc:
        logger.error("junyi_classroom_api: malformed token response")
        raise JunyiApiUnavailable from exc

    session = None
    try:
        classrooms = _list_classrooms(http, access_token, junyi_identity_id)
        if classrooms:
            session = _seal(_PURPOSE_IMPORT, user_id, school_id, expires_in, {"access_token": access_token})
    finally:
        if session is None:
            _revoke(http, access_token)
    return [classroom.summary for classroom in classrooms], session


def end_import_session(http: httpx.Client, *, user_id: int, school_id: int, import_session: str) -> None:
    """Revoke a session that will not be used."""
    _revoke(http, _unseal(_PURPOSE_IMPORT, import_session, user_id, school_id)["access_token"])


def read_import_rows(
    http: httpx.Client,
    *,
    user_id: int,
    school_id: int,
    junyi_identity_id: str,
    import_session: str,
    requested_class_ids: list[str],
) -> list[JunyiClassStudentImportRow]:
    """Step 3: read every student of the chosen classes, then revoke the token.

    The class list is read again so only this teacher's classes can be asked
    for. The token is revoked as soon as reading ends, before anything is
    written, so no later failure can leave it valid. Only an outage keeps it:
    the teacher can then retry within the 10 minutes.
    """
    access_token = _unseal(_PURPOSE_IMPORT, import_session, user_id, school_id)["access_token"]
    try:
        chosen = [
            classroom
            for classroom in _list_classrooms(http, access_token, junyi_identity_id)
            if classroom.summary.junyi_class_id in requested_class_ids
        ]
        # Deleted on Junyi since the teacher picked it, or never theirs.
        if {c.summary.junyi_class_id for c in chosen} != set(requested_class_ids):
            raise JunyiAuthorizationError(_CLASS_GONE_MESSAGE)
        rows: list[JunyiClassStudentImportRow] = []
        for classroom in chosen:
            summary = classroom.summary
            students = _read_students(http, access_token, classroom)
            # An empty class still gets created, the same as BigQuery's
            # one-row-without-student shape.
            rows += students or [
                JunyiClassStudentImportRow(
                    junyi_class_id=summary.junyi_class_id,
                    class_name=summary.class_name,
                    class_code=summary.class_code,
                    student_user_id="",
                    display_name=None,
                    student_email=None,
                )
            ]
    except JunyiApiUnavailable:
        raise
    except Exception:
        _revoke(http, access_token)
        raise
    _revoke(http, access_token)
    return rows
