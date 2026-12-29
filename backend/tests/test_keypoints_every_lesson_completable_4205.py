"""每一課的重點表：教材寫的都要上畫面、填得完、交得出去、批改可信（#4205 / #4206 / #4207）。

2026-12 逐課實測，154 課有重點表的課裡 149 課至少有一個問題，而當時所有的門都是綠的 ——
因為每道門只看自己那一段：形狀門看「有沒有空列」、逐字門看教材檔、profile 門看計數
跟 rows 自己對不對得上。沒有一道門從「教材檔」一路問到「學生交卷拿到的分數」。

這支就是那一條線。預期值直接從 `keypoints.*.yml` 走訪出來，不經過被測的轉換程式。
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path

import pytest
import yaml

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.routes import stories as stories_route  # noqa: E402
from app.services.ai_generation.story_structure import (  # noqa: E402
    _fuzzy_match_chinese,
    grade_story_structure,
)
from app.services.keypoints_to_structure import APPROVED_WORDING  # noqa: E402
from app.services.lesson_loader import get_lesson_by_id, search_lessons  # noqa: E402
from app.services.story_structure_qa_lib import is_choice_instruction  # noqa: E402
from tests.test_live_quiz_engine import auth_header, client, setup_db, student1  # noqa: F401, E402

LESSONS = os.path.join(os.path.dirname(__file__), "..", "data", "lessons")
GAP = re.compile(r"【([^】]*)】")

# 掃不到東西的時候「0 個違規」也會綠。下限讓那種情況講實話。
MIN_TABLES, MIN_BLANKS, MIN_CHOICES = 160, 1400, 220

# 教材裡真的印著中括號、不是空格的地方。新增一課之前先看原稿：
# 如果那是要學生填的，問題在轉換程式，不是在這張表。
PRINTED_BRACKETS = {"L0094": 2, "L0124": 1, "L0151": 2, "L0156": 1}

# 教材檔把句尾抄進最後一個選項，轉換時還給句子（#4208，2026-12-29 對過原稿）。
TAIL_IN_OPTION = {("L0042", "沮喪逃避，用成績證明自己。"): "沮喪逃避"}
# 這一題是排順序不是單選：畫面上做成填順序，不是一組可勾的選項。
ORDERING_QUESTIONS = {"L0041"}


def _norm(value) -> str:
    return re.sub(r"\s+", "", str(value))


def _cells(rows):
    """(row_index, sub_row_index, cell) —— 批改用的定位方式。"""
    for i, row in enumerate(rows):
        yield i, None, row
        for j, sub in enumerate(row.get("sub_rows") or []):
            yield i, j, sub


def _slots(cell) -> list[dict]:
    return cell.get("blanks") or [{"answer": a} for a in cell.get("blank_hints") or []]


@pytest.fixture(scope="module")
def tables() -> list[dict]:
    out = []
    for summary in search_lessons():
        lesson = get_lesson_by_id(summary["id"])
        rounds = (lesson.get("repeat_rounds") or {}).items()
        for table in [lesson.get("story_structure_table"),
                      *((r or {}).get("story_structure_table") for _, r in rounds)]:
            if table:
                full = stories_route._format_yaml_structure_table(table)
                out.append({
                    "uid": lesson["lesson_uid"], "id": lesson["id"], "full": full,
                    "client": stories_route._sanitize_structure_for_client(full),
                    "text": lesson.get("full_text") or "\n".join(lesson.get("paragraphs") or []),
                })
    assert len(out) >= MIN_TABLES, f"只掃到 {len(out)} 張表 —— 這支測試沒掃到課"
    return out


def _authored(node, blanks: list, choices: list) -> None:
    """從教材檔走訪出每一個空格答案、每一組選項（含正解）。不認識欄位名也照收。"""
    if isinstance(node, list):
        for item in node:
            _authored(item, blanks, choices)
        return
    if not isinstance(node, dict):
        return
    for key, value in node.items():
        key = str(key)
        if re.search(r"(^|_)blanks?$", key) and not isinstance(value, str):
            for blank in value if isinstance(value, list) else [value]:
                if isinstance(blank, dict) and _norm(blank.get("answer", "")):
                    blanks.append(_norm(blank["answer"]))
        elif key.endswith("options") and isinstance(value, (dict, list)):
            items = list(value.items()) if isinstance(value, dict) else list(enumerate(value, 1))
            prefix = key[: -len("options")]
            names = [prefix + "answers", prefix + "answer", prefix + "multi_answer"]
            if not prefix:
                names.insert(0, "choice_index")
            answer = next((node[n] for n in names if node.get(n) is not None), None)
            wanted = {str(a) for a in (answer if isinstance(answer, list) else [answer])}
            choices.append((
                tuple(_norm(text) for _, text in items),
                tuple(i for i, (name, _) in enumerate(items) if str(name) in wanted),
            ))
        _authored(value, blanks, choices)


@pytest.fixture(scope="module")
def authored() -> dict[str, tuple[list, list]]:
    out: dict[str, tuple[list, list]] = {}
    for uid in sorted(os.listdir(LESSONS)):
        folder = os.path.join(LESSONS, uid, "v3")
        if not (uid.startswith("L") and os.path.isdir(folder)):
            continue
        blanks, choices = [], []
        for name in sorted(os.listdir(folder)):
            if re.fullmatch(r"keypoints\.[^.]+\.yml|keypoints\.yml", name):
                with open(os.path.join(folder, name), encoding="utf-8") as f:
                    _authored((yaml.safe_load(f) or {}).get("keypoints") or {}, blanks, choices)
        if blanks or choices:
            out[uid] = (blanks, choices)
    return out


def test_every_authored_blank_reaches_the_student(tables, authored):
    """教材檔的每一個空格答案，批改用的那一份裡都要有（#4206：原本 36 課掉了 81 格）。"""
    served: dict[str, Counter] = {}
    for t in tables:
        pool = served.setdefault(t["uid"], Counter())
        for _, _, cell in _cells(t["full"]["rows"]):
            for slot in _slots(cell):
                if "options" in slot:  # 選項式空格：教材的答案可能寫「①」「①多」或「多」
                    i = slot["correct_option"]
                    mark = "①②③④⑤⑥⑦⑧⑨⑩"[i]
                    pool[("choice", mark, _norm(slot["options"][i]))] += 1
                else:
                    pool[_norm(slot["answer"])] += 1

    missing, total = [], 0
    for uid, (blanks, _) in authored.items():
        pool = served.get(uid, Counter())
        for answer in blanks:
            total += 1
            hit = answer if pool[answer] else next(
                (k for k in pool if isinstance(k, tuple) and pool[k]
                 and answer in (k[1], k[2], k[1] + k[2])), None)
            if hit is not None:
                pool[hit] -= 1
            else:
                missing.append((uid, answer))
    assert total >= MIN_BLANKS, f"只數到 {total} 個空格 —— 走訪沒走到"
    assert not missing, f"{len(missing)} 個空格沒上畫面：{missing[:10]}"


def test_every_authored_choice_reaches_the_student_with_its_answer(tables, authored):
    """每一組選項都要點得到，而且正解要對（#4206：原本 18 課掉了 37 組）。"""
    served: dict[str, list] = {}
    for t in tables:
        pool = served.setdefault(t["uid"], [])
        for _, _, cell in _cells(t["full"]["rows"]):
            if cell.get("options"):
                pool.append((tuple(map(_norm, cell["options"])), tuple(cell["correct_options"])))
            pool += [(tuple(map(_norm, s["options"])), (s["correct_option"],))
                     for s in cell.get("blanks") or [] if "options" in s]

    missing, total = [], 0
    for uid, (_, choices) in authored.items():
        for texts, right in choices:
            choice = (tuple(TAIL_IN_OPTION.get((uid, x), x) for x in texts), right)
            total += 1
            if choice in served.get(uid, []):
                served[uid].remove(choice)
            elif uid not in ORDERING_QUESTIONS:
                missing.append((uid, choice))
    assert total >= MIN_CHOICES, f"只數到 {total} 組選項 —— 走訪沒走到"
    assert not missing, f"{len(missing)} 組選項沒上畫面或正解不對：{missing[:5]}"


def test_blanks_drawn_equal_blanks_counted(tables):
    """畫面上看得到的空格數 = 計數與批改用的空格數（#4205：原本 56 課填完也交不出去）。"""
    bad = []
    for t in tables:
        graded = [cell for _, _, cell in _cells(t["full"]["rows"])]
        for (i, j, cell), full in zip(_cells(t["client"]["rows"]), graded, strict=True):
            drawn = sum(
                not is_choice_instruction(m.group(0))
                for field in (("label", "stem", "stem_after") if cell["interactive_type"] == "checkbox"
                              else ("label", "value"))
                for m in GAP.finditer(cell.get(field) or "")
            )
            if drawn != len(_slots(full)):
                bad.append((t["uid"], i, j, f"畫 {drawn} 格、數 {len(_slots(full))} 格"))
    assert not bad, f"{len(bad)} 格對不起來：{bad[:10]}"


def test_options_sit_under_the_question_they_belong_to(tables):
    """「(多選)」那一行後面還有別題時，選項要跟在那一行下面（#4208，原本 3 課排在最後）。"""
    below = 0
    for t in tables:
        for _, _, cell in _cells(t["client"]["rows"]):
            if cell["interactive_type"] != "checkbox":
                continue
            below += bool(cell.get("stem_after"))
            lines = [ln for ln in (cell.get("stem") or "").split("\n") if ln.strip()]
            asks = [i for i, ln in enumerate(lines)
                    if re.search("單選|多選|複選|打勾", ln) and "【" not in ln]
            assert not asks or asks[-1] == len(lines) - 1, (t["uid"], cell["label"], lines)
    assert below >= 5, f"只有 {below} 格的選項排在句子中間 —— 規則沒有作用"


def test_worksheets_checked_against_the_original(tables):
    """2026-12-29 對過老師原稿的三課（#4208）。"""
    by_uid = {t["uid"]: t["client"]["rows"] for t in tables}     # [0] 是標題

    ghost = by_uid["L0120"]         # 表頭「超自然事件｜【　】｜鬼壓床」，結論跨兩欄
    assert [(s["label"], s["value"]) for s in ghost[1]["sub_rows"]] == [
        ("①", "【　　　】"), ("②", "鬼壓床")]
    assert not any("鬼火" in s["label"] for r in ghost for s in r.get("sub_rows") or [])
    assert ghost[-1]["label"] == "結論" and not ghost[-1].get("sub_rows")

    boxer = by_uid["L0042"][2]["sub_rows"][0]
    assert boxer["stem"].endswith("(多選)")
    assert "就【　　　】，用成績證明自己。」" in boxer["stem_after"]
    assert boxer["blanks"][0]["options"] == ["正面迎擊", "沮喪逃避"]

    # 原稿自己印了兩次，案主決定線上只留一次。教材檔仍忠實於原稿。
    row = by_uid["L0178"][1]["sub_rows"][1]
    assert "「就可能開始【　　　】自己」" in row["value"]
    assert [b["options"] for b in row["blanks"]] == [["相信", "懷疑"]]


def test_approved_wording_still_applies(tables):
    """每一條核准的更正都要還對得到教材檔，而且畫面上不再出現印錯的字。"""
    root = Path(__file__).resolve().parents[1] / "data" / "lessons"
    source = "".join(p.read_text(encoding="utf-8") for p in root.glob("L*/v3/keypoints*.yml"))
    shown = json.dumps([t["client"] for t in tables], ensure_ascii=False)
    for printed in APPROVED_WORDING:
        assert printed in source, f"教材檔已經沒有「{printed}」，這條更正可以刪了"
        assert printed not in shown


def test_worksheet_rows_point_at_the_row_they_came_from(tables):
    """版面那一份用 `row_index` 指回批改那一份，不靠標籤文字配對（#3596 同一族）。"""
    for t in tables:
        rows = t["client"]["rows"]
        for ws in t["client"].get("worksheet_rows") or []:
            row = rows[ws["row_index"]]
            if ws["kind"] == "section_block":
                assert ws["section"] == row["label"], (t["uid"], ws["section"])
                assert [x["label"] for x in ws["items"]] == [s["label"] for s in row["sub_rows"]], t["uid"]
            else:
                assert (ws["label"], ws["value"]) == (row["label"], row["value"]), t["uid"]


def test_no_answer_in_anything_sent_to_the_student(tables):
    """整份回應遞迴找一遍（含區段標題、勾選題題幹），不只看某幾個欄位。"""
    leaks = []
    for t in tables:
        for hit in GAP.finditer(json.dumps(t["client"], ensure_ascii=False)):
            if hit.group(1).replace("\\u3000", "").strip(" 　") and not is_choice_instruction(hit.group(0)):
                leaks.append((t["uid"], hit.group(0)))
        body = json.dumps(t["client"], ensure_ascii=False)
        assert not re.search(r'"(hint|blank_hints|correct_options?|answer)"', body), t["uid"]
    assert not leaks, f"答案送到學生端：{leaks[:10]}"


def test_printed_brackets_are_only_where_the_worksheet_prints_them(tables):
    """〖…〗 = 原稿本來就印著中括號。多出來代表有空格沒接到答案、被當成印刷字。"""
    found = Counter()
    for t in tables:
        found[t["uid"]] += json.dumps(t["full"]["rows"], ensure_ascii=False).count("〖")
    assert {k: v for k, v in found.items() if v} == PRINTED_BRACKETS


# ── 批改 ──────────────────────────────────────────────────────────────────────


def _answers(table, text_for, option_for=None) -> list[dict]:
    """替每個空格產一筆作答，格式跟前端送出的一樣。"""
    out = []
    for i, j, cell in _cells(table["full"]["rows"]):
        where = {"row_index": i} if j is None else {"row_index": i, "sub_row_index": j}
        if cell["interactive_type"] == "checkbox":
            right = cell["correct_options"]
            wrong = [k for k in range(len(cell["options"])) if k not in right]
            out.append({**where, "selected_options": wrong if option_for == "wrong" else right})
        for k, slot in enumerate(_slots(cell)):
            if "options" in slot:
                right = slot["correct_option"]
                picked = (right + 1) % len(slot["options"]) if option_for == "wrong" else right
                out.append({**where, "blank_index": k, "selected_option": picked})
            else:
                out.append({**where, "blank_index": k, "value": text_for(cell, slot)})
    return out


def _grade(table, answers) -> dict:
    return asyncio.run(grade_story_structure(table["full"], answers, table["text"]))


def test_the_teachers_own_answers_score_full_marks(tables):
    """照標準答案填就要滿分（#4207：原本 24 課照答案填會被判錯）。"""
    bad = []
    for t in tables:
        result = _grade(t, _answers(t, lambda _c, slot: slot["answer"]))
        if result["score"] != 100:
            bad.append((t["uid"], result["score"], [r for r in result["results"] if not r["correct"]][:2]))
    assert not bad, f"{len(bad)} 張表照答案填不是滿分：{bad[:3]}"


def test_nonsense_never_scores(tables):
    """亂填一定是錯的 —— 數字、符號、英文的空格以前寫什麼都對（#4207，12 課）。"""
    bad = []
    for t in tables:
        result = _grade(t, _answers(t, lambda *_: "zzz", option_for="wrong"))
        bad += [(t["uid"], r["correct_answer"][:20]) for r in result["results"] if r["correct"]]
    assert not bad, f"{len(bad)} 題亂填也對：{bad[:10]}"


def test_copying_words_from_the_question_never_scores(tables):
    """抄題目的字不能算對（#4207：原本單一空格 384 題裡 375 題會）。"""
    tried, bad = 0, []
    for t in tables:
        for i, j, cell in _cells(t["full"]["rows"]):
            slots = _slots(cell)
            if cell["interactive_type"] != "fill_blank" or len(slots) != 1 or not slots[0]["answer"]:
                continue
            answer = slots[0]["answer"]
            question = GAP.sub("，", cell["label"] if cell.get("blank_in_label") else cell["value"])
            word = next((w[:2] for w in re.findall(r"[一-鿿]{2,}", question)
                         if not set(w[:2]) & set(answer)), None)
            if not word:
                continue
            tried += 1
            where = {"row_index": i} if j is None else {"row_index": i, "sub_row_index": j}
            result = _grade(t, [{**where, "blank_index": 0, "value": word}])
            bad += [(t["uid"], word, answer) for r in result["results"] if r["correct"]]
    assert tried >= 300, f"只試了 {tried} 題"
    assert not bad, f"{len(bad)}/{tried} 題抄題目就對：{bad[:10]}"


def test_short_answers_must_be_fully_correct(tables):
    """三個字以內要全對：少一個字、換一個字都是錯（#4208 第 1 點）。"""
    tried, bad = 0, []
    for t in tables:
        for change in (lambda a: a[:-1], lambda a: a[:-1] + "龘"):
            answers = _answers(t, lambda _c, slot: change(slot["answer"]))
            typed = {(a["row_index"], a.get("sub_row_index"), a.get("blank_index")): a.get("value")
                     for a in answers}
            for r in _grade(t, answers)["results"]:
                answer = r["correct_answer"]
                value = typed[(r["row_index"], r.get("sub_row_index"), r.get("blank_index"))]
                if not value or not re.fullmatch(r"[一-鿿]{2,3}", str(answer)):
                    continue
                tried += 1
                if r["correct"]:
                    bad.append((t["uid"], value, answer))
    assert tried >= 1400, f"只試了 {tried} 題"
    assert not bad, f"{len(bad)}/{tried} 題字沒寫對也算對：{bad[:10]}"


@pytest.mark.parametrize(("student", "answer", "correct"), [
    ("自然", "自燃", False), ("燃", "自燃", False), ("會自燃", "自燃", False), ("自燃。", "自燃", True),
    ("念琴", "陳念琴", False), ("陳念琴", "陳念琴", True),
    ("高手", "強壯的人/高手", True), ("高", "強壯的人/高手", False), ("強壯的人", "強壯的人/高手", True),
    ("硯台", "佳硯/硯臺", True), ("狗、貓", "貓、狗", True), ("貓狗", "貓、狗", True), ("貓", "貓、狗", False),
    ("文", "文（采）", True), ("文采", "文（采）", True), ("采", "文（采）", False),
    ("三十二", "十二、三", False), ("2-4", "2～4", True), ("24", "2～4", False), ("！", "自燃", False),
    ("快速眼動", "快速眼動期", True),  # 四個字以上維持原本的寬鬆規則
])
def test_what_counts_as_fully_correct(student, answer, correct):
    assert _fuzzy_match_chinese(student, answer) is correct


def test_grading_works_on_an_instance_that_never_served_the_question(client, student1, monkeypatch):
    """出題跟交卷落在不同台機器（或中間重啟）也要能批改，不是回 400（#4207）。"""
    store: dict = {}
    monkeypatch.setattr(stories_route, "_get_cached_structure", store.get)
    monkeypatch.setattr(stories_route, "_set_cached_structure", store.__setitem__)
    headers = auth_header(student1["token"])
    structure = client.get("/api/stories/20098/structure", headers=headers).json()
    assert structure["rows"]
    store.clear()  # 換一台：記憶體裡什麼都沒有
    response = client.post(
        "/api/stories/20098/structure/grade", headers=headers,
        json={"answers": [{"row_index": 0, "value": "x"}]},
    )
    assert response.status_code == 200, response.text
    assert "score" in response.json()
