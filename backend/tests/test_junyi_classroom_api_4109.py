"""Class import through Junyi's classroom API (issue #4109).

``FakeJunyi`` plays Junyi's authorization server and classroom API at the HTTP
level (httpx.MockTransport), following doc/oauth_server/classroom_api.md. It
checks PKCE, single-use codes, expiry and revocation itself, so a client that
skips one of those steps fails here.

The Datastore keys below were produced by google-cloud-datastore's
``Key.to_legacy_urlsafe`` for made-up ids, not by the code under test.
"""

import base64
import hashlib
import uuid
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

import test_junyi_class_import as base
from test_junyi_class_import import _enable_flag_by_default, client, setup_db  # noqa: F401 - fixtures

from app.config import settings
from app.main import app
from app.models.school import Classroom, ClassroomStudent
from app.models.user import User
from app.routes.classrooms.classroom_junyi_import import get_junyi_bq_client, get_junyi_http_client
from app.services import junyi_classroom_api
from app.services.junyi_bigquery_client import FakeJunyiBigQueryClient

CLASS_KEY = "agZzfmRlbW9yGAsSC1N0dWRlbnRMaXN0GICAgICAgIAKDA"
CLASS_BQ_ID = '"StudentList", 5629499534213120'
OTHER_CLASS_KEY = "agZzfmRlbW9yEQsSC1N0dWRlbnRMaXN0GAcM"
# Old classes have a parent key, so the text form does not fit the column.
OLD_CLASS_KEY = (
    "agZzfmRlbW9yYgsSCFVzZXJEYXRhIkN1c2VyX2lkX2tleV9odHRwOi8vaWQuZXhhbXBsZS50ZXN0LzAxMjM0NTY3"
    "ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmDAsSC1N0dWRlbnRMaXN0GCoM"
)
OLD_CLASS_KEY_SIBLING = OLD_CLASS_KEY[:-4] + "GCsM"

ISSUER = "https://junyi.example.test"
RESOURCE = f"{ISSUER}/api/v2/external/classroom"
API = "/api/classrooms/junyi-import"


class FakeJunyi:
    PAGE_SIZE = 3

    def __init__(self, teacher_id: str, classes: dict[str, list[tuple[str | None, str | None]]]):
        self.teacher_id = teacher_id
        self.classes = classes
        self.codes: dict[str, dict] = {}
        self.tokens: dict[str, str] = {}  # token -> valid | expired | revoked
        self.student_requests = 0
        self.fail_student_request: int | None = None
        self.failure = httpx.Response(502)

    def approve(self, authorization_url: str) -> dict:
        """The teacher presses 允許. Returns the callback parameters."""
        query = {k: v[0] for k, v in parse_qs(urlsplit(authorization_url).query).items()}
        assert query["response_type"] == "code"
        assert query["code_challenge_method"] == "S256"
        assert query["resource"] == RESOURCE
        assert query["scope"] == "my:classroom.read"
        assert query["client_id"] == settings.junyi_oauth_client_id
        code = f"code-{len(self.codes)}"
        self.codes[code] = query
        return {"code": code, "state": query["state"], "iss": ISSUER}

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/oauth2/token":
            return self._token({k: v[0] for k, v in parse_qs(request.content.decode()).items()})
        if path == "/oauth2/revoke":
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            assert form["client_id"] == settings.junyi_oauth_client_id
            self.tokens[form["token"]] = "revoked"
            return httpx.Response(200)
        if self.tokens.get(request.headers["Authorization"].removeprefix("Bearer ")) != "valid":
            return httpx.Response(401, json={"error": "ACCESS_TOKEN_INVALID", "message": "expired"})
        if path == "/api/v2/external/classroom":
            return httpx.Response(200, json={"data": {
                "teacher": {"userId": self.teacher_id},
                "classrooms": [
                    {"classroomId": key, "name": f"班 {i}", "code": f"C{i}", "studentCount": len(students)}
                    for i, (key, students) in enumerate(self.classes.items())
                ],
            }})
        class_id = path.removeprefix("/api/v2/external/classroom/").removesuffix("/student")
        return self._students(class_id, request.url.params)

    def _token(self, form: dict) -> httpx.Response:
        issued = self.codes.pop(form["code"], None)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest())
        if (
            issued is None
            or challenge.decode().rstrip("=") != issued["code_challenge"]
            or any(form[k] != issued[k] for k in ("client_id", "redirect_uri", "resource"))
        ):
            return httpx.Response(400, json={"error": "invalid_grant"})
        token = f"tok-{len(self.tokens)}-secret"
        self.tokens[token] = "valid"
        return httpx.Response(200, json={
            "access_token": token, "token_type": "Bearer", "expires_in": 600, "scope": "my:classroom.read",
        })

    def _students(self, class_id: str, params: httpx.QueryParams) -> httpx.Response:
        self.student_requests += 1
        if self.student_requests == self.fail_student_request:
            return self.failure
        assert 1 <= int(params["limit"]) <= 200
        start = int(params.get("cursor", "0"))
        students = self.classes[class_id]
        end = start + self.PAGE_SIZE  # fewer than `limit`, as the API allows
        return httpx.Response(200, json={"data": {
            "classroomId": class_id,
            "students": [{"userId": u, "displayName": n} for u, n in students[start:end]],
            "nextCursor": str(end) if end < len(students) else None,
        }})


@pytest.fixture(autouse=True)
def _api_mode(monkeypatch):
    monkeypatch.setattr(settings, "junyi_class_import_source", "api")
    monkeypatch.setattr(settings, "junyi_sso_base_url", ISSUER)
    yield
    app.dependency_overrides.pop(get_junyi_http_client, None)
    app.dependency_overrides.pop(get_junyi_bq_client, None)


class Import:
    """One teacher going through the import, step by step."""

    def __init__(self, client, name: str, classes: dict, junyi_teacher: str | None = None):
        self.client = client
        self.identity = f"http://id.example.test/{name}-{uuid.uuid4().hex}"
        self.teacher = base._register_teacher(
            client, name, base._test_school_id, junyi_identity_id=self.identity
        )
        self.headers = base.auth_header(self.teacher["token"])
        self.junyi = FakeJunyi(junyi_teacher or self.identity, classes)

        def http():
            with httpx.Client(transport=httpx.MockTransport(self.junyi.handle)) as c:
                yield c

        app.dependency_overrides[get_junyi_http_client] = http

    def post(self, path: str, **body):
        return self.client.post(
            f"{API}/{path}", json={"school_id": base._test_school_id, **body}, headers=self.headers
        )

    def listing(self) -> dict:
        resp = self.client.get(f"{API}/classes?school_id={base._test_school_id}", headers=self.headers)
        assert resp.status_code == 200, resp.text
        return resp.json()

    def start(self) -> tuple[str, dict]:
        resp = self.post("authorization")
        assert resp.status_code == 200, resp.text
        return resp.json()["pending"], self.junyi.approve(resp.json()["authorization_url"])

    def authorize(self) -> dict:
        pending, callback = self.start()
        resp = self.post("authorization/complete", pending=pending, **callback)
        assert resp.status_code == 200, resp.text
        return resp.json()

    def run(self, *class_ids: str):
        result = self.authorize()
        ids = list(class_ids) or [c["junyi_class_id"] for c in result["classes"]]
        return self.post("import", junyi_class_ids=ids, import_session=result["import_session"])

    def classrooms(self) -> list[Classroom]:
        with base.TestingSessionLocal() as db:
            return db.query(Classroom).filter(Classroom.teacher_id == self.teacher["user_id"]).all()

    def roster(self) -> set[tuple[str, str]]:
        with base.TestingSessionLocal() as db:
            return set(
                db.query(User.junyi_identity_id, User.name)
                .join(ClassroomStudent, ClassroomStudent.student_id == User.id)
                .join(Classroom, Classroom.id == ClassroomStudent.classroom_id)
                .filter(Classroom.teacher_id == self.teacher["user_id"])
                .all()
            )


def _students(prefix: str, count: int) -> list[tuple[str, str]]:
    return [(f"http://id.example.test/{prefix}-{i}", f"{prefix} {i}") for i in range(count)]


class TestStoredClassId:
    def test_same_text_as_bigquery(self):
        assert junyi_classroom_api.stored_class_id(CLASS_KEY) == CLASS_BQ_ID
        assert junyi_classroom_api.stored_class_id(OTHER_CLASS_KEY) == '"StudentList", 7'

    def test_old_class_with_parent_fits_the_column_and_stays_distinct(self):
        first = junyi_classroom_api.stored_class_id(OLD_CLASS_KEY)
        sibling = junyi_classroom_api.stored_class_id(OLD_CLASS_KEY_SIBLING)
        path = '"UserData", "user_id_key_http://id.example.test/0123456789abcdef0123456789abcdef", "StudentList", 42'
        assert first == "sha256:" + hashlib.sha256(path.encode()).hexdigest()[:56]
        assert len(first) <= Classroom.junyi_class_id.type.length
        assert first != sibling

    @pytest.mark.parametrize("bad", ["", "%%%", "abcd", CLASS_KEY[:-6], "班級"])
    def test_unknown_format_is_an_error_not_a_guess(self, bad):
        with pytest.raises(ValueError):
            junyi_classroom_api.stored_class_id(bad)


class TestFullImport:
    def test_reads_every_page_then_revokes(self, client):
        students = _students("page", 7)  # 3 + 3 + 1
        flow = Import(client, "paging", {CLASS_KEY: students})
        assert flow.listing() == {"linked": True, "authorization_required": True, "classes": []}

        resp = flow.run()

        assert resp.status_code == 200, resp.text
        assert resp.json()["added_students"] == 7
        assert flow.roster() == set(students)
        assert flow.junyi.student_requests == 3
        assert list(flow.junyi.tokens.values()) == ["revoked"]

    def test_browser_never_sees_the_verifier_or_token(self, client):
        flow = Import(client, "sealed", {CLASS_KEY: _students("sealed", 1)})
        start = flow.post("authorization").json()
        assert "code_verifier" not in start["authorization_url"]
        result = flow.authorize()
        token = next(iter(flow.junyi.tokens))
        assert token not in str(result)

    def test_student_without_id_is_skipped_and_nameless_gets_placeholder(self, client):
        flow = Import(client, "nulls", {
            CLASS_KEY: [(None, "沒有帳號"), ("http://id.example.test/nameless", None)],
        })
        assert flow.run().json()["added_students"] == 1
        ((identity, name),) = flow.roster()
        assert identity == "http://id.example.test/nameless"
        assert name.startswith("均一學生")

    def test_empty_class_is_created(self, client):
        flow = Import(client, "emptyclass", {CLASS_KEY: []})
        assert flow.run().json()["classes_created"] == 1

    def test_teacher_without_classes_gets_no_session_and_token_is_revoked(self, client):
        flow = Import(client, "noclasses", {})
        assert flow.authorize() == {"classes": [], "import_session": None}
        assert list(flow.junyi.tokens.values()) == ["revoked"]

    def test_only_the_chosen_class_is_read(self, client):
        flow = Import(client, "chosen", {CLASS_KEY: _students("a", 1), OTHER_CLASS_KEY: _students("b", 1)})
        assert flow.run(CLASS_BQ_ID).status_code == 200
        assert flow.junyi.student_requests == 1
        assert [c.junyi_class_id for c in flow.classrooms()] == [CLASS_BQ_ID]

    def test_class_deleted_or_not_owned_stops_the_whole_import(self, client):
        flow = Import(client, "notmine", {CLASS_KEY: _students("mine", 1)})
        resp = flow.run(CLASS_BQ_ID, '"StudentList", 999')
        assert resp.status_code == 409
        assert flow.classrooms() == []
        assert list(flow.junyi.tokens.values()) == ["revoked"]

    def test_nothing_left_to_import_ends_the_authorization(self, client):
        flow = Import(client, "allimported", {CLASS_KEY: []})
        assert flow.run().status_code == 200
        result = flow.authorize()
        assert result["classes"][0]["already_imported"] is True
        assert result["import_session"] is None
        assert set(flow.junyi.tokens.values()) == {"revoked"}


class TestSameClassAcrossSources:
    def _bigquery(self, flow, monkeypatch, students):
        monkeypatch.setattr(settings, "junyi_class_import_source", "bigquery")
        rows = [
            base._row(f"user_id_key_{flow.identity}", CLASS_BQ_ID, "班 0", f"user_id_key_{uid}", name)
            for uid, name in students
        ]
        app.dependency_overrides[get_junyi_bq_client] = lambda: FakeJunyiBigQueryClient(rows)

    def test_class_imported_from_bigquery_is_reused_by_the_api(self, client, monkeypatch):
        students = _students("switch", 4)
        flow = Import(client, "switch", {CLASS_KEY: students})
        self._bigquery(flow, monkeypatch, students[:3])
        assert flow.post("import", junyi_class_ids=[CLASS_BQ_ID]).json()["added_students"] == 3

        # A second class keeps the session open; the first is imported again.
        monkeypatch.setattr(settings, "junyi_class_import_source", "api")
        flow.junyi.classes[OTHER_CLASS_KEY] = []
        assert flow.authorize()["classes"][0]["already_imported"] is True
        assert flow.run(CLASS_BQ_ID).json() == {
            "added_students": 1, "skipped_existing_students": 3, "classes_created": 0, "classes_reused": 1,
        }
        assert len(flow.classrooms()) == 1
        assert flow.roster() == set(students)

    def test_rolling_back_to_bigquery_still_recognises_the_class(self, client, monkeypatch):
        students = _students("rollback", 2)
        flow = Import(client, "rollback", {CLASS_KEY: students})
        assert flow.run().status_code == 200
        self._bigquery(flow, monkeypatch, students)
        listing = flow.listing()
        assert listing["authorization_required"] is False
        assert listing["classes"][0]["already_imported"] is True

    def test_old_class_with_parent_key_reimports_into_the_same_class(self, client):
        flow = Import(client, "oldclass", {
            OLD_CLASS_KEY: _students("old", 2), OLD_CLASS_KEY_SIBLING: _students("sib", 1),
        })
        old_ids = [junyi_classroom_api.stored_class_id(key) for key in flow.junyi.classes]
        assert flow.run().json()["classes_created"] == 2
        flow.junyi.classes[CLASS_KEY] = []
        assert [c["already_imported"] for c in flow.authorize()["classes"]] == [True, True, False]
        again = flow.run(*old_ids).json()
        assert (again["classes_created"], again["classes_reused"], again["added_students"]) == (0, 2, 0)
        assert len(flow.classrooms()) == 2


class TestAuthorizationFailures:
    """409, never 401: the frontend logs the teacher out of LingoLeap on 401."""

    @pytest.mark.parametrize("change", [{"state": "forged"}, {"iss": "https://evil.example.test"}])
    def test_forged_callback_is_refused_before_the_code_is_used(self, client, change):
        flow = Import(client, "forged", {CLASS_KEY: []})
        pending, callback = flow.start()
        resp = flow.post("authorization/complete", pending=pending, **{**callback, **change})
        assert resp.status_code == 409
        assert flow.junyi.tokens == {}

    def test_rejected_code_asks_to_authorize_again(self, client):
        flow = Import(client, "badcode", {CLASS_KEY: []})
        pending, callback = flow.start()
        assert flow.post("authorization/complete", pending=pending, **callback).status_code == 200
        replay = flow.post("authorization/complete", pending=pending, **callback)
        assert replay.status_code == 409
        assert "重新授權" in replay.json()["detail"]

    @pytest.mark.parametrize("token_state", ["expired", "revoked"])
    def test_dead_token_writes_nothing_and_a_new_authorization_works(self, client, token_state):
        flow = Import(client, f"dead{token_state}", {CLASS_KEY: _students(token_state, 2)})
        session = flow.authorize()["import_session"]
        flow.junyi.tokens = dict.fromkeys(flow.junyi.tokens, token_state)
        resp = flow.post("import", junyi_class_ids=[CLASS_BQ_ID], import_session=session)
        assert resp.status_code == 409
        assert "重新授權" in resp.json()["detail"]
        assert flow.classrooms() == []
        assert flow.run().json()["added_students"] == 2

    def test_session_expires_after_ten_minutes(self, client, monkeypatch):
        flow = Import(client, "tenmin", {CLASS_KEY: _students("tenmin", 1)})
        session = flow.authorize()["import_session"]
        now = junyi_classroom_api.time.time()
        monkeypatch.setattr(junyi_classroom_api.time, "time", lambda: now + 601)
        resp = flow.post("import", junyi_class_ids=[CLASS_BQ_ID], import_session=session)
        assert resp.status_code == 409
        assert flow.junyi.student_requests == 0

    def test_copied_session_is_useless_to_another_teacher(self, client):
        victim = Import(client, "victim", {CLASS_KEY: _students("victim", 1)})
        session = victim.authorize()["import_session"]
        thief = Import(client, "thief", {})
        thief.junyi.tokens = victim.junyi.tokens
        resp = thief.post("import", junyi_class_ids=[CLASS_BQ_ID], import_session=session)
        assert resp.status_code == 409
        assert thief.classrooms() == []

    def test_session_is_bound_to_the_school_it_was_opened_for(self):
        start = junyi_classroom_api.start_authorization(user_id=1, school_id=1)
        state = parse_qs(urlsplit(start["authorization_url"]).query)["state"][0]
        # Everything but the school is valid; http=None proves Junyi is never called.
        with pytest.raises(junyi_classroom_api.JunyiAuthorizationError):
            junyi_classroom_api.complete_authorization(
                None, user_id=1, school_id=2, junyi_identity_id="x",
                pending=start["pending"], code="c", state=state, iss=ISSUER,
            )

    def test_pending_state_cannot_be_used_as_an_import_session(self, client):
        flow = Import(client, "purpose", {CLASS_KEY: []})
        pending, _ = flow.start()
        for session in (pending, "garbage", None):
            resp = flow.post("import", junyi_class_ids=[CLASS_BQ_ID], import_session=session)
            assert resp.status_code == 409

    def test_other_junyi_account_is_refused_and_revoked(self, client):
        flow = Import(client, "mismatch", {CLASS_KEY: []}, junyi_teacher="http://id.example.test/someone-else")
        pending, callback = flow.start()
        resp = flow.post("authorization/complete", pending=pending, **callback)
        assert resp.status_code == 409
        assert "不同" in resp.json()["detail"]
        assert list(flow.junyi.tokens.values()) == ["revoked"]


class TestJunyiOutage:
    def test_failure_on_a_later_page_writes_nothing_and_can_be_retried(self, client):
        students = _students("outage", 5)
        flow = Import(client, "outage", {CLASS_KEY: students})
        session = flow.authorize()["import_session"]
        flow.junyi.fail_student_request = 2
        body = {"junyi_class_ids": [CLASS_BQ_ID], "import_session": session}
        assert flow.post("import", **body).status_code == 503
        assert flow.classrooms() == []

        assert flow.post("import", **body).json()["added_students"] == 5
        assert list(flow.junyi.tokens.values()) == ["revoked"]

    @pytest.mark.parametrize("failure, status, token_state", [
        (httpx.Response(404, json={"error": "STUDENTLIST_NOT_FOUND", "message": "x"}), 409, "revoked"),
        (httpx.Response(404, text="Not Found"), 503, "valid"),  # Junyi switched the API off
    ])
    def test_404_while_reading_students(self, client, failure, status, token_state):
        flow = Import(client, "gone", {CLASS_KEY: _students("gone", 1)})
        flow.junyi.fail_student_request = 1
        flow.junyi.failure = failure
        assert flow.run().status_code == status
        assert flow.classrooms() == []
        assert list(flow.junyi.tokens.values()) == [token_state]


class TestAccess:
    @pytest.mark.parametrize("path", ["authorization", "authorization/complete", "import"])
    def test_login_required(self, client, path):
        assert client.post(f"{API}/{path}", json={"school_id": base._test_school_id}).status_code in (401, 403)

    def test_other_school_is_forbidden(self, client):
        flow = Import(client, "otherschool", {})
        resp = client.post(
            f"{API}/authorization", json={"school_id": base._other_school_id}, headers=flow.headers
        )
        assert resp.status_code == 403

    def test_authorization_endpoints_do_not_exist_with_the_default_source(self, client, monkeypatch):
        flow = Import(client, "defaultsource", {CLASS_KEY: []})
        pending, callback = flow.start()
        monkeypatch.setattr(
            settings, "junyi_class_import_source", type(settings).model_fields["junyi_class_import_source"].default
        )
        assert flow.post("authorization").status_code == 404
        assert flow.post("authorization/complete", pending=pending, **callback).status_code == 404
        assert flow.junyi.tokens == {}
