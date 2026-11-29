"""#4182：能力估計的即時校準，快取過期時不能驚群；路由要有限流。

校準與取數都換成「很慢＋計次」的替身，只測鎖與限流，不碰真資料。
全部只在本機跑（不對任何雲端發流量）。
"""
from __future__ import annotations

import os
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import JSON, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth.dependencies import get_current_user
from app.auth.rate_limiter import general_rate_limiter
from app.database import get_db
from app.main import app
from app.models import Base
from app.models.user import User
from app.services.ability import service
from app.services.ability.rasch import ItemCalibration


@pytest.fixture()
def slow_calibration(monkeypatch):
    calls = {"n": 0}
    lock = threading.Lock()

    def slow(_attempts, min_n=0):
        with lock:
            calls["n"] += 1
        time.sleep(0.3)
        return {"L0:q0": ItemCalibration(difficulty=0.0, se=0.1, n=99)}

    monkeypatch.setattr(service, "first_attempts", lambda db, user_id=None: [])
    monkeypatch.setattr(service, "calibrate_items", slow)
    monkeypatch.setattr(service, "load_offline_calibration", lambda path=None: None)
    service.reset_calibration_cache()
    yield calls
    service.reset_calibration_cache()


def _run_concurrently(n):
    barrier = threading.Barrier(n)
    out = []

    def worker():
        barrier.wait()
        out.append(service._calibration(None))

    ths = [threading.Thread(target=worker) for _ in range(n)]
    [t.start() for t in ths]
    [t.join() for t in ths]
    return out


def test_單一請求照常拿到校準結果_正向對照(slow_calibration):
    got = service._calibration(None)
    assert slow_calibration["n"] == 1
    assert list(got) == ["L0:q0"]


def test_冷快取20個併發只算一次(slow_calibration):
    out = _run_concurrently(20)
    assert slow_calibration["n"] == 1, f"驚群：算了 {slow_calibration['n']} 次"
    assert len(out) == 20 and all(list(o) == ["L0:q0"] for o in out)


def test_快取過期時20個併發只算一次且有人拿舊值不被擋住(slow_calibration):
    service._calibration(None)
    assert slow_calibration["n"] == 1
    service._cache["at"] -= service.CALIBRATION_TTL_SECONDS + 1  # 讓它過期
    t0 = time.perf_counter()
    out = _run_concurrently(20)
    assert slow_calibration["n"] == 2, f"過期後該只重算一次，實際累計 {slow_calibration['n']}"
    assert len(out) == 20 and all(list(o) == ["L0:q0"] for o in out)
    assert time.perf_counter() - t0 < 2.0


# ── 路由限流（student 角色，登入者 key）──────────────────────────────
engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def _db():
    db = Session()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture()
def student_client():
    for t in Base.metadata.sorted_tables:
        for c in t.columns:
            if isinstance(c.type, JSONB):
                c.type = JSON()
    Base.metadata.create_all(bind=engine)
    db = Session()
    db.add(User(id=1, username="u1", name="u", email="u1" + "@" + "t.test", password_hash="demo1234"))
    db.commit()
    db.close()
    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user] = lambda: User(
        id=1, username="u1", name="u", email="u1" + "@" + "t.test", password_hash="demo1234"
    )
    general_rate_limiter.reset()
    service.reset_calibration_cache()
    yield TestClient(app)
    app.dependency_overrides.clear()
    general_rate_limiter.reset()
    Base.metadata.drop_all(bind=engine)


def test_能力路由有限流_超過上限回429_之前都是200(student_client):
    codes = [student_client.get("/api/learning/ability/me").status_code for _ in range(35)]
    assert codes[:30] == [200] * 30, codes
    assert 429 in codes[30:], codes
