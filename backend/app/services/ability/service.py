"""能力估計（#4164）的資料接線：從 McqAttempt 取每題第一次作答，校準題目、估計單一學生。

資料不足時誠實回「估計中」，不硬給等級。
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

from sqlalchemy import func
from sqlalchemy.orm import Session

from ...models.mcq_attempt import McqAttempt
from .rasch import (
    ItemCalibration,
    LEVEL_LABELS,
    calibrate_items,
    grade_prior,
    level_for,
    precision_hint,
    update_ability,
)

MIN_ITEM_RESPONSES = 30
# 題目難度全站共用，不必每次請求都重算；10 分鐘內共用同一份校準
CALIBRATION_TTL_SECONDS = 600
READY_MAX_SD = 0.6
READY_MIN_LESSONS = 3
_cache: dict = {"at": 0.0, "value": None}
_recalc_lock = threading.Lock()


def reset_calibration_cache() -> None:
    _cache["at"] = 0.0
    _cache["value"] = None


# 離線批次校準檔：有檔就用檔（上正式站走這條，不必每次請求掃全表）；沒檔才即時算
OFFLINE_CALIBRATION_PATH = Path(__file__).resolve().parents[3] / "data" / "ability_calibration.json"


def load_offline_calibration(path: Path | None = None) -> dict[str, ItemCalibration] | None:
    p = path or OFFLINE_CALIBRATION_PATH
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        items = {
            k: ItemCalibration(difficulty=float(v["difficulty"]), se=float(v["se"]), n=int(v["n"]))
            for k, v in raw["items"].items()
        }
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
    # 空的校準等於沒有檔：否則所有學生都拿不到等級，還沒有任何提示
    return items or None


def build_calibration_payload(db: Session) -> dict:
    cal = calibrate_items(first_attempts(db), min_n=MIN_ITEM_RESPONSES)
    return {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "min_n": MIN_ITEM_RESPONSES,
        "items": {k: {"difficulty": round(v.difficulty, 4), "se": round(v.se, 4), "n": v.n} for k, v in cal.items()},
    }


def _calibration(db: Session):
    offline = load_offline_calibration()
    if offline is not None:
        return offline
    snap = _cache["value"]
    if snap is not None and time.monotonic() - _cache["at"] <= CALIBRATION_TTL_SECONDS:
        return snap
    # #4182：過期瞬間只讓一個請求重算（全表掃描）。已有舊值時其他請求直接拿舊值不排隊；
    # 還沒有任何值（冷啟動）才等那一個算完，避免每個請求各掃一次全表
    stale = _cache["value"]
    if not _recalc_lock.acquire(blocking=stale is None):
        return stale
    try:
        if not _fresh():
            fresh_value = calibrate_items(first_attempts(db), min_n=MIN_ITEM_RESPONSES)
            _cache["value"] = fresh_value
            _cache["at"] = time.monotonic()
            return fresh_value
        return _cache["value"] if _cache["value"] is not None else stale
    finally:
        _recalc_lock.release()


def _fresh() -> bool:
    return _cache["value"] is not None and time.monotonic() - _cache["at"] <= CALIBRATION_TTL_SECONDS


def first_attempts(db: Session, user_id: int | None = None) -> list[tuple[str, str, bool]]:
    """每位學生每題只取第一筆作答（id 最小的那筆）。回 (學生, 題目, 是否答對)。"""
    first_ids = db.query(func.min(McqAttempt.id)).group_by(McqAttempt.user_id, McqAttempt.lesson_id, McqAttempt.question_id)
    q = db.query(McqAttempt.user_id, McqAttempt.lesson_id, McqAttempt.question_id, McqAttempt.is_correct).filter(
        McqAttempt.id.in_(first_ids.scalar_subquery())
    )
    if user_id is not None:
        q = q.filter(McqAttempt.user_id == user_id)
    return [(str(u), f"{lesson}:{qid}", bool(ok)) for u, lesson, qid, ok in q.all()]


def estimate_for_user(db: Session, user_id: int, grade: int | None) -> dict:
    calibration = _calibration(db)
    mine = first_attempts(db, user_id)
    scored = [(calibration[item].difficulty, ok) for _, item, ok in mine if item in calibration]
    lessons_done = len({item.split(":", 1)[0] for _, item, _ in mine})
    prior = grade_prior(grade if grade else 4)
    est = update_ability(prior.mean, prior.sd, scored)
    # 只答一兩題時等級幾乎全來自年級起始值，不給等級
    ready = len(scored) > 0 and (est.sd <= READY_MAX_SD or lessons_done >= READY_MIN_LESSONS)
    return {
        "calibrated_items": len(calibration),
        "scored_answers": len(scored),
        "lessons_done": lessons_done,
        "ready": ready,
        "level": level_for(est.mean) if ready else None,
        "level_label": LEVEL_LABELS[level_for(est.mean) - 1] if ready else None,
        "theta": round(est.mean, 2) if ready else None,
        "sd": round(est.sd, 2),
        "hint": precision_hint(lessons_done, est.sd),
        "disclaimer": "這是參考 PISA 分級的自家等級，題目難度以本平台作答資料估計，尚未做外部對照",
    }
