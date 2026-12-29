"""互動聚光燈的契約（specs/modules/interactive_spotlight/INTENT.md）。

題目做不做得完、畫面畫不畫得出來在前端測（interactive-spotlight/__tests__/allLessons.test.tsx，
168 課全跑）；這裡守資料、注音、送給誰。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.routes.stories import _ANON_WITHHELD_FIELDS, get_lesson_zhuyin, get_story  # noqa: E402
from app.services import interactive_spotlight as mod  # noqa: E402
from app.services.lesson_loader import get_all_lessons  # noqa: E402
from app.auth.jwt import create_access_token  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
UIDS = sorted(p.stem for p in mod.DATA.glob("L*.json") if "." not in p.stem)
UI_TEXT = json.loads((ROOT / "frontend/src/components/interactive-spotlight/uiText.json").read_text("utf-8"))
LESSONS = {row["lesson_uid"]: row for row in get_all_lessons() if row.get("lesson_uid")}

#: 產品端還沒重新設計、繼續用舊版聚光燈的課
STILL_CLASSIC = {"L0029", "L0063", "L0136", "L0144"}


def leaves(items):
    for item in items:
        if item["type"] == "group":
            yield from leaves(item["parts"])
        else:
            yield item


def nodes(node):
    yield node
    for child in node.values() if isinstance(node, dict) else node if isinstance(node, list) else ():
        yield from nodes(child)


@pytest.fixture(scope="module")
def token():
    return create_access_token(1)


def test_which_lessons_have_it():
    """有舊版聚光燈的課，除了清單上那四課都有新版 —— 少一課不會報錯，只會安靜地退回舊版。"""
    classic = {uid for uid, row in LESSONS.items() if row.get("spotlight_v2") or row.get("strategy_exercise")}
    assert len(UIDS) == 168
    assert set(UIDS) <= set(LESSONS)
    assert classic - set(UIDS) == STILL_CLASSIC


def test_it_is_the_right_lesson():
    """檔名對到的課，課文要真的是那一課（曾經出過「內容放錯課」）。"""
    clean = lambda s: re.sub(r"[^\u4e00-\u9fff]", "", s)  # noqa: E731
    wrong = []
    for uid in UIDS:
        doc = mod.interactive_spotlight(uid)
        assert doc["lesson_uid"] == uid
        paras = [clean(p) for p in (doc.get("passage") or {}).get("paras", []) if isinstance(p, str)]
        grams = {p[i:i + 4] for p in paras for i in range(len(p) - 3)}
        served = clean(json.dumps(LESSONS[uid], ensure_ascii=False, default=str))  # 文言文的原文不在 paragraphs
        assert grams, uid
        if sum(g in served for g in grams) / len(grams) < 0.6:
            wrong.append(uid)
    assert not wrong


def test_items_are_well_formed():
    for uid in UIDS:
        keys = []
        for item in leaves(i for s in mod.interactive_spotlight(uid)["sections"] for i in s["items"]):
            where = f"{uid} {item['key']}"
            keys.append(item["key"])
            if item["type"] == "mark":
                assert sum(n for n, _ in item["tokens"]) == mod.utf16_length(item["text"]), where
                assert any(kind == 2 for _, kind in item["tokens"]), where
            if item["type"] == "choice" and "answer" in item:
                answers = item["answer"] if isinstance(item["answer"], list) else [item["answer"]]
                assert answers and all(0 <= a < len(item["options"]) for a in answers), where
            if item["type"] == "sort":
                assert all(0 <= card["c"] < len(item["categories"]) for card in item["items"]), where
            for hint in item.get("hints") or []:
                if isinstance(hint, dict):
                    assert 0 <= hint["choice"]["answer"] < len(hint["choice"]["options"]), where
        assert keys and len(set(keys)) == len(keys), uid


def test_images_exist():
    missing = []
    for uid in UIDS:
        for node in nodes(mod.interactive_spotlight(uid)):
            if isinstance(node, dict) and node.get("src"):
                assert node.get("alt") or node.get("caption"), (uid, node)
                if not (ROOT / "frontend/public/spotlight-interactive" / uid / node["src"]).is_file():
                    missing.append((uid, node["src"]))
    assert not missing


def test_every_shown_text_has_zhuyin():
    """改了內容卻沒重跑注音，那幾句會退回字型預設讀音而且沒有人會發現。
    重跑：python backend/scripts/generate_interactive_spotlight_zhuyin.py"""
    ui = {t for t in UI_TEXT.values() if mod._HAN.search(t)}
    stale = {}
    for uid in UIDS:
        rows = {r["text"]: r for r in mod.interactive_spotlight_zhuyin(uid)}
        assert all(len(r["ssz"]) == r["n"] == mod.utf16_length(t) for t, r in rows.items()), uid
        lost = (set(mod.shown_texts(mod.interactive_spotlight(uid))) | ui) - set(rows)
        if lost:
            stale[uid] = sorted(lost)[:2]
    assert not stale


def test_two_text_lesson_gets_one_spotlight_per_text():
    before = json.dumps(LESSONS["L0111"]["repeat_rounds"], ensure_ascii=False, sort_keys=True)
    first, rounds = mod.with_interactive_spotlight("L0111", LESSONS["L0111"]["repeat_rounds"])
    second = rounds["r4d9j"]["interactive_spotlight"]
    assert [len(first["sections"]), len(second["sections"])] == [1, 1]
    assert first["sections"] != second["sections"]
    assert rounds["r4d9j"]["paragraphs"] == LESSONS["L0111"]["repeat_rounds"]["r4d9j"]["paragraphs"]
    assert json.dumps(LESSONS["L0111"]["repeat_rounds"], ensure_ascii=False, sort_keys=True) == before


def test_only_logged_in_callers_get_it(token):
    """裡面有答案（#4181）。"""
    assert "interactive_spotlight" in _ANON_WITHHELD_FIELDS
    for uid in ("L0001", "L0111"):
        story_id = str(LESSONS[uid]["id"])
        member = get_story(story_id, token=token)
        guest = get_story(story_id, token=None)
        assert member.interactive_spotlight["lesson_uid"] == uid
        assert guest.interactive_spotlight is None
        assert "interactive_spotlight" not in json.dumps(guest.repeat_rounds, default=str)

        sections = lambda body: {t["section"] for t in body["texts"]}  # noqa: E731
        assert "interactive_spotlight" in sections(get_lesson_zhuyin(uid, token=token))
        assert "interactive_spotlight" not in sections(get_lesson_zhuyin(uid, token=None))


@pytest.mark.parametrize("uid", [None, "", "L9999", "../L0001", "L0001.zhuyin", "_ui"])
def test_unknown_or_odd_uid(uid):
    assert mod.interactive_spotlight(uid) is None
