"""#4181：沒登入的人不能從課程詳情拿到各題型的答案。

匿名（QR 訪客）只會被放行到「讀全文做記號」「重點朗讀」兩個步驟，只用課文與朗讀資料。
習題類模組（語詞填空、聚光燈、文白比對…）對匿名一律拿掉；登入學生照舊拿得到，因為學生端本機批改。
欄位清單有「全覆蓋」棘輪：StoryDetail 新增欄位必須被明確歸類，否則測試紅。
"""
from __future__ import annotations

import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.routes import stories as stories_route  # noqa: E402
from app.schemas.story import StoryDetail  # noqa: E402
from tests.test_live_quiz_engine import auth_header, client, setup_db, student1  # noqa: F401, E402


def _empty(v):
    return v in (None, [], {}, "")


def test_every_story_field_is_classified_for_anonymous_callers():
    """新欄位一定要選邊：送給匿名（ALLOWED）或拿掉（WITHHELD），不能預設外洩。"""
    allowed = set(stories_route._ANON_ALLOWED_FIELDS)
    withheld = set(stories_route._ANON_WITHHELD_FIELDS)
    assert not (allowed & withheld), allowed & withheld
    assert set(StoryDetail.model_fields) == allowed | withheld


def test_anonymous_detail_withholds_exercise_modules_for_every_lesson(client):
    ids = [s["id"] for s in client.get("/api/stories?page_size=300").json()["stories"]]
    assert len(ids) >= 170
    leaked = []
    for sid in ids:
        body = client.get(f"/api/stories/{sid}").json()
        for f in stories_route._ANON_WITHHELD_FIELDS:
            if not _empty(body.get(f)):
                leaked.append((sid, f))
    assert not leaked, f"匿名仍拿得到習題欄位（前 10 筆）：{leaked[:10]}"


def test_anonymous_still_gets_what_the_guest_reader_needs(client):
    """正向對照：匿名要的課文與朗讀資料還在，否則上一條只是整個端點壞了。"""
    body = client.get("/api/stories/20016").json()
    assert body["title"] and body["paragraphs"]
    assert "step_sequence" in body and "manifest_sections" in body


@pytest.mark.parametrize("field", ["fill_in_blank", "spotlight_v2", "interactive_spotlight"])
def test_logged_in_student_still_gets_exercise_modules(client, student1, field):
    """正向對照：登入學生拿得到（學生端本機批改要用）。"""
    body = client.get("/api/stories/20016", headers=auth_header(student1["token"])).json()
    assert not _empty(body.get(field)), f"{field} 登入後不該空"


# answer_carrier 在 self_check_before_reading 只是「學生自填」這類備註，不是答案；真答案一定同時帶 blanks / answer
ANSWER_SHAPED_KEYS = {"answer", "answers", "teacher_note", "explanation", "blanks"}


def _answer_paths(node, path=""):
    """遞迴找答案形狀的鍵（任何深度），回路徑清單。"""
    found = []
    if isinstance(node, dict):
        for k, v in node.items():
            here = f"{path}.{k}"
            if k in ANSWER_SHAPED_KEYS and not _empty(v):
                found.append(here)
            if isinstance(k, str) and k.endswith("_blanks") and not _empty(v):
                found.append(here)
            found += _answer_paths(v, here)
    elif isinstance(node, list):
        for i, v in enumerate(node):
            found += _answer_paths(v, f"{path}[{i}]")
    return found


def test_anonymous_response_has_no_answer_shaped_keys_at_any_depth_for_every_lesson(client):
    """欄位名層級的棘輪擋不住「搬到輪次底下」：任何深度出現答案形狀的鍵就紅。"""
    ids = [s["id"] for s in client.get("/api/stories?page_size=300").json()["stories"]]
    assert len(ids) >= 170
    leaks = []
    for sid in ids:
        for path in _answer_paths(client.get(f"/api/stories/{sid}").json()):
            leaks.append((sid, path))
    assert not leaks, f"匿名回應仍有答案形狀的鍵（前 10 筆）：{leaks[:10]}"


def test_answer_scanner_catches_known_leak_shapes():
    """正向對照：掃描器抓得到我們要抓的形狀，否則上一條空過。"""
    assert _answer_paths({"repeat_rounds": {"x": {"fill_in_blank": [{"answer": "A"}]}}})
    assert _answer_paths({"parts": [{"reading_relay": {"items": [{"answer": 2}]}}]})
    assert _answer_paths({"summary_table": {"blanks": [{"x": 1}]}})
    assert _answer_paths({"rounds": {"r": {"full_text_annotate": {"summary_table": {"rows": [{"blanks": [{"answer": "1130"}]}]}}}}})
    assert not _answer_paths({"paragraphs": ["a"], "answer": None})


def test_summary_table_stays_readable_for_guests_but_without_blanks(client):
    """20137 的摘要表要讓訪客讀（FullTextAnnotate 會畫），挖空格的答案不能送。"""
    body = client.get("/api/stories/20137").json()
    st = body.get("summary_table")
    assert st and st.get("rows"), "摘要表整個不見了，訪客讀不到"
    assert not _answer_paths(st)


def test_anonymous_rounds_and_multi_text_parts_keep_reading_content(client, student1):
    """多篇課：第 2、3 篇的課文與朗讀（前端會把該輪覆蓋到頂層用）還在；登入學生照舊拿得到習題。"""
    ids = [s["id"] for s in client.get("/api/stories?page_size=300").json()["stories"]]
    seen_rounds = seen_parts = 0
    for sid in ids:
        body = client.get(f"/api/stories/{sid}").json()
        for slug, mods in (body.get("repeat_rounds") or {}).items():
            seen_rounds += 1
            assert set(mods) <= stories_route._ANON_ROUND_KEYS, (sid, slug, set(mods))
            assert mods.get("paragraphs"), (sid, slug, "輪次的課文不見了")
        for part in body.get("multi_text_parts") or []:
            seen_parts += 1
            assert set(part) <= stories_route._ANON_PART_KEYS, (sid, set(part))
            assert (part.get("body") or {}).get("paragraphs"), (sid, "課文不見了")
    assert seen_rounds >= 8 and seen_parts >= 3, (seen_rounds, seen_parts)
    # 正向對照：登入學生仍拿得到該輪的習題模組
    auth = auth_header(student1["token"])
    logged_rounds = [
        client.get(f"/api/stories/{i}", headers=auth).json().get("repeat_rounds") or {} for i in (20029, 20063)
    ]
    assert any(set(m) - stories_route._ANON_ROUND_KEYS for r in logged_rounds for m in r.values())
    parts = client.get("/api/stories/20144", headers=auth).json().get("multi_text_parts") or []
    assert any(set(p) - stories_route._ANON_PART_KEYS for p in parts)


# ── 注音端點是第二道門：複審實測匿名可從 /lessons/{uid}/zhuyin 拿到 1898 筆答案與解析原文 ──
import glob as _glob  # noqa: E402
import re as _re  # noqa: E402

_ZHUYIN_ANSWER_SEGS = {"answer", "answers", "answer_carrier", "explanation", "teacher_note", "blanks"}
_ZHUYIN_MODULES = {
    "multiple_choice", "fill_in_blank", "spotlight_v2", "spotlight", "keypoints", "keypoints_followup_questions",
    "story_structure_table", "vocab_application", "vocab_definitions", "vocab_review", "word_matching",
    "sentence_matching", "self_challenge", "comprehension", "reading_relay",
}


def _zhuyin_segments(section: str):
    return [s for s in _re.split(r"[.\[\]:#]+", section.replace("served:", "")) if s]


def _lesson_uids():
    here = os.path.join(os.path.dirname(__file__), "..", "data", "lessons")
    return sorted(os.path.basename(p) for p in _glob.glob(os.path.join(here, "L*")))


def test_anonymous_zhuyin_does_not_serve_answer_text_for_every_lesson(client):
    uids = _lesson_uids()
    assert len(uids) >= 170
    leaks = []
    for uid in uids:
        r = client.get(f"/api/lessons/{uid}/zhuyin")
        if r.status_code != 200:
            continue
        for t in r.json()["texts"]:
            segs = _zhuyin_segments(t["section"])
            bad = (set(segs) & _ZHUYIN_ANSWER_SEGS) or (set(segs) & _ZHUYIN_MODULES) or any(s.endswith("_blanks") for s in segs)
            if bad:
                leaks.append((uid, t["section"]))
    assert not leaks, f"匿名注音端點仍送出習題／答案段落（前 10 筆）：{leaks[:10]}"


def test_anonymous_zhuyin_still_serves_reading_text(client):
    """正向對照：課名與讀全文、重點朗讀的段落還在，否則上一條只是端點壞了。"""
    r = client.get("/api/lessons/L0001/zhuyin")
    uid = "L0001" if r.status_code == 200 else _lesson_uids()[0]
    texts = client.get(f"/api/lessons/{uid}/zhuyin").json()["texts"]
    firsts = {_zhuyin_segments(t["section"])[0] for t in texts}
    assert "title" in firsts and "full_text_annotate" in firsts, firsts


def test_logged_in_zhuyin_keeps_exercise_text(client, student1):
    """正向對照：登入學生拿得到完整對照表（習題的注音要靠它）。"""
    uid = next(u for u in _lesson_uids() if client.get(f"/api/lessons/{u}/zhuyin").status_code == 200)
    anon = client.get(f"/api/lessons/{uid}/zhuyin").json()["texts"]
    full = client.get(f"/api/lessons/{uid}/zhuyin", headers=auth_header(student1["token"])).json()["texts"]
    assert len(full) > len(anon)
