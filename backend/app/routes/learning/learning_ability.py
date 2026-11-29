"""能力估計查詢（#4164）：學生看自己的閱讀等級與「準不準」提示。"""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ...auth.dependencies import get_current_user
from ...auth.rate_limiter import make_general_rate_limit_dependency
from ...database import get_db
from ...models.user import User
from ...services.ability.service import estimate_for_user

router = APIRouter()


# #4182：這條路由冷快取時會掃 McqAttempt 全表，加路由層限流（key 為登入者 id，沿用既有機制）
@router.get(
    "/learning/ability/me",
    dependencies=[Depends(make_general_rate_limit_dependency(max_requests=30, window_seconds=60, name="ability-me"))],
)
def get_my_ability(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return estimate_for_user(db, current_user.id, getattr(current_user.student_profile, "grade", None))
