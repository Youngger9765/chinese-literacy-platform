"""Junyi class/student import endpoints (issue #3380).

Both endpoints are fully gated behind ``settings.junyi_class_import_enabled``
(404 when off). Authorization mirrors ``create_classroom``: the caller must
have standing in the target school. The real cross-tenant boundary lives in
the parametrised BigQuery query (``WHERE teacher_user_id = @caller``) plus the
service-layer allowlist; this route adds school-membership + rate limiting.

With ``settings.junyi_class_import_source == "api"`` (#4109) the classes come
from Junyi's classroom API instead, and the boundary is the teacher's own
consent on Junyi. The teacher then goes through the two /authorization
endpoints first. A consent that is missing, expired or revoked answers 409, not
401: the frontend treats 401 as "logged out of LingoLeap".
"""

from collections.abc import Iterator

import httpx
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ...auth.dependencies import get_current_user
from ...auth.policies import is_system_admin
from ...auth.rate_limiter import InMemoryRateLimiter
from ...database import get_db
from ...config import settings
from ...models.school import School
from ...models.user import User
from ...schemas.classroom import (
    JunyiAuthorizationCompleteRequest,
    JunyiAuthorizationCompleteResponse,
    JunyiAuthorizationStartRequest,
    JunyiAuthorizationStartResponse,
    JunyiImportClassesResponse,
    JunyiImportRequest,
    JunyiImportResponse,
)
from ...services import junyi_classroom_api
from ...services.junyi_bigquery_client import JunyiBigQueryError
from ...services.junyi_class_import_service import (
    describe_importable_classes,
    import_junyi_classes,
    list_importable_classes,
    write_import_rows,
)
from ...services.junyi_classroom_api import JunyiApiUnavailable, JunyiAuthorizationError

router = APIRouter(tags=["classrooms"])
_junyi_import_rate_limiter = InMemoryRateLimiter()


def get_junyi_bq_client():
    from ...services.junyi_bigquery_client import DemoJunyiBigQueryClient, RealJunyiBigQueryClient

    if settings.junyi_bq_mode == "fake":
        return DemoJunyiBigQueryClient()
    return RealJunyiBigQueryClient()


def get_junyi_http_client() -> Iterator[httpx.Client]:
    with httpx.Client(timeout=10.0) as client:
        yield client


def _uses_api() -> bool:
    return settings.junyi_class_import_source == "api"


def _check_access(user: User, school_id: int, db: Session, bucket: str, limit: int) -> None:
    if not settings.junyi_class_import_enabled:
        raise HTTPException(status_code=404, detail="Not Found")
    _require_school_membership(user, school_id, db)
    if not _junyi_import_rate_limiter.check_with_info(f"{bucket}:{user.id}", limit, 60).allowed:
        raise HTTPException(status_code=429, detail="Too many requests")


def _require_school_membership(current_user: User, school_id: int, db: Session) -> School:
    """(#3804) system_admin, or a `teacher` scoped to this school.

    The org_admin-of-the-school's-org bypass is retired.
    """
    school = db.query(School).filter(School.id == school_id).first()
    if school is None:
        raise HTTPException(status_code=404, detail="School not found")
    if is_system_admin(current_user.id, db):
        return school
    is_member = any(
        ur.is_active and ur.role.name == "teacher"
        and ur.scope_type == "school" and ur.scope_id == str(school.id)
        for ur in current_user.user_roles
    )
    if not is_member:
        raise HTTPException(status_code=403, detail="Not authorized for this school")
    return school


@router.get("/classrooms/junyi-import/classes", response_model=JunyiImportClassesResponse)
def get_junyi_importable_classes(
    school_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    bq_client=Depends(get_junyi_bq_client),
):
    _check_access(current_user, school_id, db, "list", 20)
    if _uses_api():
        linked = current_user.junyi_identity_id is not None
        return {"linked": linked, "authorization_required": linked, "classes": []}
    try:
        return list_importable_classes(db, current_user, school_id, bq_client)
    except JunyiBigQueryError as exc:
        raise HTTPException(status_code=503, detail="暫時查不到均一資料，請稍後再試") from exc


def _require_api_mode_and_linked(user: User) -> str:
    if not _uses_api():
        raise HTTPException(status_code=404, detail="Not Found")
    if user.junyi_identity_id is None:
        raise HTTPException(status_code=400, detail="請先連結均一帳號，才能匯入均一班級")
    return user.junyi_identity_id


@router.post("/classrooms/junyi-import/authorization", response_model=JunyiAuthorizationStartResponse)
def post_junyi_authorization(
    payload: JunyiAuthorizationStartRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _check_access(current_user, payload.school_id, db, "authorize", 10)
    _require_api_mode_and_linked(current_user)
    return junyi_classroom_api.start_authorization(current_user.id, payload.school_id)


@router.post(
    "/classrooms/junyi-import/authorization/complete", response_model=JunyiAuthorizationCompleteResponse
)
def post_junyi_authorization_complete(
    payload: JunyiAuthorizationCompleteRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    http: httpx.Client = Depends(get_junyi_http_client),
):
    _check_access(current_user, payload.school_id, db, "authorize-complete", 10)
    junyi_identity_id = _require_api_mode_and_linked(current_user)
    try:
        summaries, import_session = junyi_classroom_api.complete_authorization(
            http,
            user_id=current_user.id,
            school_id=payload.school_id,
            junyi_identity_id=junyi_identity_id,
            pending=payload.pending,
            code=payload.code,
            state=payload.state,
            iss=payload.iss,
        )
    except JunyiAuthorizationError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except JunyiApiUnavailable as exc:
        raise HTTPException(status_code=503, detail="暫時連不上均一，請稍後重新授權") from exc
    classes = describe_importable_classes(db, current_user, payload.school_id, summaries)
    if import_session is not None and all(c["already_imported"] for c in classes):
        # Nothing left to pick, so no import would ever come to revoke it.
        junyi_classroom_api.end_import_session(
            http, user_id=current_user.id, school_id=payload.school_id, import_session=import_session
        )
        import_session = None
    return {"classes": classes, "import_session": import_session}


@router.post("/classrooms/junyi-import/import", response_model=JunyiImportResponse)
def post_junyi_import(
    payload: JunyiImportRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    bq_client=Depends(get_junyi_bq_client),
    http: httpx.Client = Depends(get_junyi_http_client),
):
    _check_access(current_user, payload.school_id, db, "import", 10)
    try:
        if _uses_api():
            junyi_identity_id = _require_api_mode_and_linked(current_user)
            if payload.import_session is None:
                raise JunyiAuthorizationError(junyi_classroom_api.REAUTHORIZE_MESSAGE)
            rows = junyi_classroom_api.read_import_rows(
                http,
                user_id=current_user.id,
                school_id=payload.school_id,
                junyi_identity_id=junyi_identity_id,
                import_session=payload.import_session,
                requested_class_ids=payload.junyi_class_ids,
            )
            return write_import_rows(db, current_user, payload.school_id, payload.junyi_class_ids, rows)
        return import_junyi_classes(db, current_user, payload.school_id, payload.junyi_class_ids, bq_client)
    except JunyiAuthorizationError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except (JunyiBigQueryError, JunyiApiUnavailable) as exc:
        raise HTTPException(status_code=503, detail="暫時查不到均一資料，請稍後再試") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
