"""
Stories API — serves platform lessons from in-memory YAML data.
No database dependency for platform content.
"""

import copy
from collections import OrderedDict
from typing import Any
import re
import time
from fastapi import APIRouter, Query, HTTPException, Depends, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..database import get_db
from ..models.user import User
from ..auth.dependencies import get_current_user, oauth2_scheme
from ..auth.jwt import decode_token
from ..auth.rate_limiter import ai_rate_limiter, get_client_key
from ..services.lesson_loader import (
    search_lessons, get_lesson_by_id, get_available_grades,
)
from ..utils.slug import normalize_story_slug
from ..services.ai_service import generate_story_structure, grade_story_structure
from ..services.ai_usage_tracker import last_usage, log_ai_usage
from ..services.story_structure_cell_parser import cell_to_structure_fields
from ..services.interactive_spotlight import interactive_spotlight_zhuyin, with_interactive_spotlight
from ..services.lesson_content_loader import get_lesson_content
from ..services.lesson_layer_loaders import _to_asset_proxy_url
from ..services.worksheet_registry import get_worksheet_availability
from ..schemas.story import StoryListItem, StoryDetail, StoryListResponse, StoryIntroSchema

# ---------------------------------------------------------------------------
# Simple TTL cache for story structure results (avoids redundant Gemini calls)
# v2 cache key prefix — invalidates old non-interactive cache entries (#1082)
#
# Claude Security find_0143q5urPhQLE871jkbgHpRy (high, CWE-770): this cache
# used to be keyed on the raw `story_id` path segment + raw `p` query value.
# `normalize_story_slug` maps many different strings to the same lesson
# (extra leading zeros/L's, full-width digits, any prefix ending in "L1"...),
# and `p` was never checked against the lesson's actual repeat-round keys --
# an unrecognised `p` silently fell back to the base table but still minted
# a brand-new, permanent cache entry. A logged-in attacker (self-registration
# is open and auto-verified) could mint unlimited entries from one lesson and
# OOM the instance. Two independent fixes, both required:
#   1. The key is now built ONLY from the canonical numeric lesson id (what
#      `normalize_story_slug` already resolves to) and a `p` that's been
#      checked against `story["repeat_rounds"]` -- an unknown `p` collapses
#      to the same key as no `p` at all, matching what it actually returns.
#      See `_canonical_structure_cache_key`.
#   2. The cache is now a bounded LRU (OrderedDict, `move_to_end` on every
#      hit/write), capped at `_CACHE_MAX_ENTRIES`. The real keyspace is
#      small and fixed (number of lessons × repeat rounds, currently well
#      under 1,000), so the cap only ever bites an attacker trying to grow
#      it past what legitimate traffic could ever produce.
# ---------------------------------------------------------------------------

_structure_cache: "OrderedDict[str, tuple[float, object]]" = OrderedDict()
_CACHE_TTL = 86400  # 24 hours
_CACHE_VERSION = "v4"  # label_blanks + checkbox via cell_to_structure_fields
_CACHE_MAX_ENTRIES = 2000  # generous multiple of the real lesson×round keyspace

_BLANK_RE = re.compile(r"【([^】]*)】")


def _cell_to_row_dict(label: str, value: str) -> dict:
    """Build a StructureRow dict from a label + value string."""
    return cell_to_structure_fields(label, value)


def _cache_key(story_id: str) -> str:
    return f"{_CACHE_VERSION}:{story_id}"


def _canonical_structure_cache_key(numeric_id: int, story: dict, p: str | None) -> str:
    """Canonical cache key: numeric lesson id + a `p` validated against this
    lesson's actual repeat-round keys. An unrecognised `p` collapses to the
    same key as no `p` at all -- it falls back to the same base table either
    way, so it must not mint a distinct cache entry."""
    if not p:
        return str(numeric_id)
    from app.services.tts.lesson_mapping import _article_slug  # noqa: PLC0415

    article = _article_slug(story, p)
    if article in (story.get("repeat_rounds") or {}):
        return f"{numeric_id}:{article}"
    return str(numeric_id)


def _get_cached_structure(story_id: str):
    key = _cache_key(story_id)
    entry = _structure_cache.get(key)
    if entry and time.time() - entry[0] < _CACHE_TTL:
        _structure_cache.move_to_end(key)
        return entry[1]
    if entry is not None:
        del _structure_cache[key]
    return None


def _set_cached_structure(story_id: str, result):
    key = _cache_key(story_id)
    _structure_cache[key] = (time.time(), result)
    _structure_cache.move_to_end(key)
    while len(_structure_cache) > _CACHE_MAX_ENTRIES:
        _structure_cache.popitem(last=False)


# ---------------------------------------------------------------------------
# YAML-first: convert story_structure_table → API response (no AI call)
# ---------------------------------------------------------------------------

# 學習單用 `【…】` 裝兩種完全不同的東西：**答案**（【上升】）和**作答指示**
# （【單選】【勾選，可複選】）。第一版一律挖空 —— 指示語跟著沒了，學生看到
# `【　　　】`，不知道該勾一個還是勾多個，而選項還在，畫面看起來完全正常。
_INSTRUCTION_WORDS = ("單選", "多選", "複選", "勾選", "打勾")

# 教師版用 `□` 標**干擾項**（這個選項是錯的），緊接在圈號前面：`□②放棄`。
# 送到學生端等於把答案印出來 —— 42 課 / 256 個（#2736 查出）。
# ⚠️ 只拿掉「圈號前面那個」。`請在□打勾` 這種指示語裡的 □ 要留著。
_DISTRACTOR_BOX_RE = re.compile(r"[□■☑▢]+\s*(?=[①②③④⑤⑥⑦⑧⑨⑩])")


def _strip_blank_answers(text: str) -> str:
    """Blank out 【answer】 but keep 【單選】-style instructions.

    An instruction tells the student how to answer; blanking it removes
    information they need and leaves no trace that anything was lost.
    """

    def _one(m: re.Match) -> str:
        inner = m.group(1).strip()
        if any(w in inner for w in _INSTRUCTION_WORDS):
            return m.group(0)
        return "【　　　】"

    return _BLANK_RE.sub(_one, text)


def _strip_distractor_marks(text: str) -> str:
    """Remove the `□` that marks an option as wrong before it reaches a student."""
    return _DISTRACTOR_BOX_RE.sub("", text)


# 學生看得到的 row 允許帶的欄位。**白名單，不是黑名單。**
#
# 這裡本來是 `if k not in ("hint", "blank_hints")` —— 一份黑名單，預設放行。
# `correct_options` 從來沒被列進去，於是 41 課、104 個 checkbox 的正解索引
# 跟著題目一起送到瀏覽器（#2736 查出）。黑名單的問題不是漏了這一個，
# 是下一個新欄位一樣會靜默送出去。
#
# 改成白名單之後，新欄位預設不送；要送必須有人主動加進來，
# 而那一刻他得先回答「這個能給學生看嗎」。
# 回測鎖：backend/tests/test_structure_answer_key_not_served_2736.py
_CLIENT_VISIBLE_ROW_KEYS = frozenset(
    {"label", "value", "interactive_type", "options", "sub_rows", "blank_in_label",
     "blanks", "select_mode"}
)


def _sanitize_row_for_client(row: dict) -> dict:
    """Keep only the fields a student is allowed to see.

    ⚠️ 判分用的 `correct_options` 留在**伺服器端**的快取裡
    （`_get_cached_structure`），只是不再放進回應 —— 前端改由
    `/structure/grade` 的結果拿到正解，作答後才會知道。
    """
    out = {k: v for k, v in row.items() if k in _CLIENT_VISIBLE_ROW_KEYS}
    # ⚠️ 挖空不分列型。原本只在 fill_blank 時做，checkbox 列整條跳過 ——
    #    於是 `【①上升】`、`【文旦】` 這些答案原樣送出去（9 課 / 39 處）。
    for field in ("label", "value"):
        if out.get(field):
            out[field] = _strip_distractor_marks(_strip_blank_answers(out[field]))
    if out.get("options"):
        # ⚠️ 選項文字永遠是「多」「少」這種短詞。帶著 `【` 或 `】` 一定是切壞的碎片 ——
        #    L0072 有一列的 value 裡寫了三組行內選擇（`【□①多 ②少】`），
        #    整格按圈號切開之後 options 變成 `'少】；\n 東西越小【 柳丁 】…'` 這種東西，
        #    而 `【 柳丁 】` 是答案。碎片對學生沒有意義，留著只會洩題。
        #    該列的 value 已經把行內選擇挖成 `【　　　】`，選項來源在 `blanks[].options`。
        cleaned = [_strip_distractor_marks(o) for o in out["options"]]
        out["options"] = [o for o in cleaned if "【" not in o and "】" not in o]
        if not out["options"]:
            out.pop("options", None)
    else:
        out.pop("options", None)
    if out.get("blanks"):
        # `inline_choice` 每個空格自己的選項清單 —— `correct_option` 是判分用的
        # 正解索引，留在伺服器端快取，跟 checkbox 的 `correct_options` 同一條
        # 規則（見上面 docstring），一樣是作答後才由 `/structure/grade` 帶回。
        # 同樣套用上面 `options` 那條「帶 【／】 一定是切壞的碎片」規則——
        # 這裡的選項來自更窄的「第N個空格：…」單行，理論上不會撞到 L0072 那種
        # 跨行行內選擇碎片，但同一套防線用兩次不吃虧（code review #2776）。
        out["blanks"] = [
            {
                "options": [
                    o for o in (_strip_distractor_marks(x) for x in (b.get("options") or []))
                    if "【" not in o and "】" not in o
                ]
            }
            for b in out["blanks"]
            if isinstance(b, dict)
        ]
    else:
        out.pop("blanks", None)
    sub_rows = out.get("sub_rows")
    if sub_rows:
        out["sub_rows"] = [_sanitize_row_for_client(sr) for sr in sub_rows]
    return out


def _infer_structure_template_kind(title: str | None, labels: list[str]) -> str:
    """Infer coach/demo template from table title + row labels."""
    blob = " ".join([title or "", *labels])
    if re.search(r"假說|驗證|步驟|探究", blob):
        return "scientific"
    if re.search(r"問題", blob) and re.search(r"解決|結果|影響|成效", blob):
        return "psr"
    if re.search(r"主題|事實|主角|事例|論點", blob):
        return "theme_facts"
    return "generic"


def _derive_interaction_profile(structure: dict) -> dict:
    """Summarize how students interact with this structure table.

    Attached to GET /structure so the frontend demo/coach can branch without
    re-deriving from rows. New table formats only need to populate rows with
    interactive_type — profile fields stay stable.
    """
    fill_blank_count = 0
    checkbox_count = 0
    inline_choice_count = 0
    primary_labels: list[str] = []
    section_labels: list[str] = []

    def tally_row(row: dict) -> None:
        nonlocal fill_blank_count, checkbox_count, inline_choice_count
        itype = row.get("interactive_type")
        label = str(row.get("label") or "").strip()
        if itype == "fill_blank":
            fill_blank_count += 1
            if label:
                primary_labels.append(label)
        elif itype == "checkbox":
            checkbox_count += 1
            if label:
                primary_labels.append(label)
        elif itype == "inline_choice":
            # 分母/教練文案暫時併進 checkbox 家族計 —— 兩者都是「從選項挑」，
            # 差別只在挑的地方是句子裡的空格。今天全庫只有 2 課用到這個型，
            # 兩課都同時有其他 fill_blank/checkbox 欄位，mode 早已是 "mixed"；
            # `inline_choice_count` 額外帶出去只是給以後想細分的人一個掛勾。
            inline_choice_count += 1
            if label:
                primary_labels.append(label)

    for row in structure.get("rows") or []:
        parent_label = str(row.get("label") or "").strip()
        if parent_label:
            section_labels.append(parent_label)
        sub_rows = row.get("sub_rows") or []
        if sub_rows:
            for sub in sub_rows:
                tally_row(sub)
        else:
            tally_row(row)

    if fill_blank_count and (checkbox_count or inline_choice_count):
        mode = "mixed"
    elif fill_blank_count:
        mode = "fill_blank"
    elif checkbox_count or inline_choice_count:
        mode = "checkbox"
    else:
        mode = "display_only"

    return {
        "mode": mode,
        "template_kind": _infer_structure_template_kind(
            structure.get("title"),
            primary_labels + section_labels,
        ),
        "fill_blank_count": fill_blank_count,
        "checkbox_count": checkbox_count,
        "inline_choice_count": inline_choice_count,
        "primary_labels": primary_labels[:4],
        "layout": structure.get("layout") or "cards",
    }


def _sanitize_structure_for_client(structure: dict) -> dict:
    """Return a deep copy of structure with answers stripped for student UI."""
    result = copy.deepcopy(structure)
    result["rows"] = [_sanitize_row_for_client(r) for r in result.get("rows", [])]
    # ⚠️ `worksheet_rows` 是跟 `rows` **不同的結構**，走的是另一條消毒路徑。
    #    干擾項移除當初只加在 `_sanitize_row_for_client`（管 `rows` 的那條），
    #    這裡漏掉了 —— staging 實測 40 課仍有 39 個 `□①` 從這條漏出去。
    #    兩條路都要做同一件事，所以抽成一個函式，避免下次又只改一邊。
    def _clean(text: str) -> str:
        return _strip_distractor_marks(_strip_blank_answers(text or ""))

    for ws in result.get("worksheet_rows") or []:
        if ws.get("kind") == "pair":
            ws["label"] = _clean(ws.get("label"))
            ws["value"] = _clean(ws.get("value"))
        elif ws.get("kind") == "section_block":
            for item in ws.get("items") or []:
                item["label"] = _clean(item.get("label"))
                item["value"] = _clean(item.get("value"))
    result["interaction_profile"] = _derive_interaction_profile(result)
    return result


def _parse_yaml_table_row(raw_row: list) -> dict | None:
    """Parse one YAML story_structure_table row into a normalized item."""
    if not isinstance(raw_row, list) or not raw_row:
        return None

    n = len(raw_row)
    if n == 1:
        return {"kind": "title", "text": str(raw_row[0]).strip()}

    if n == 2:
        return {
            "kind": "pair",
            "label": str(raw_row[0]).strip(),
            "value": str(raw_row[1]).strip(),
        }

    if n == 3:
        return {
            "kind": "nested_triple",
            "section": str(raw_row[0]).strip(),
            "sub_label": str(raw_row[1]).strip(),
            "value": str(raw_row[2]).strip(),
        }

    label = str(raw_row[0]).strip()
    remainder = [str(c) for c in raw_row[1:]]
    if len(remainder) % 2 == 0:
        return {
            "kind": "paired_block",
            "label": label,
            "pairs": [
                {"sub_label": remainder[i], "value": remainder[i + 1]}
                for i in range(0, len(remainder), 2)
            ],
        }

    return {
        "kind": "pair",
        "label": label,
        "value": " ".join(remainder),
    }


def _merge_parsed_to_structure_rows(parsed: list[dict]) -> list[dict]:
    """Convert parsed items into grading-friendly rows (group nested triples)."""
    rows: list[dict] = []
    i = 0
    while i < len(parsed):
        item = parsed[i]
        kind = item["kind"]

        if kind == "title":
            rows.append({
                "label": item["text"],
                "value": "",
                "interactive_type": "display",
            })
            i += 1
            continue

        if kind == "pair":
            rows.append(_cell_to_row_dict(item["label"], item["value"]))
            i += 1
            continue

        if kind == "nested_triple":
            section = item["section"]
            sub_rows: list[dict] = []
            while (
                i < len(parsed)
                and parsed[i]["kind"] == "nested_triple"
                and parsed[i]["section"] == section
            ):
                cur = parsed[i]
                sub_rows.append(_cell_to_row_dict(cur["sub_label"], cur["value"]))
                i += 1
            rows.append({
                "label": section,
                "value": "",
                "interactive_type": "display",
                "sub_rows": sub_rows,
            })
            continue

        if kind == "paired_block":
            sub_rows = [
                _cell_to_row_dict(p["sub_label"], p["value"])
                for p in item["pairs"]
            ]
            rows.append({
                "label": item["label"],
                "value": "",
                "interactive_type": "display",
                "sub_rows": sub_rows,
            })
            i += 1
            continue

        i += 1

    return rows


def _build_worksheet_rows(parsed: list[dict]) -> tuple[str | None, list[dict]]:
    """Build 紙本學習單 HTML table rows (title / pair / section_block)."""
    title: str | None = None
    worksheet_rows: list[dict] = []
    i = 0

    while i < len(parsed):
        item = parsed[i]
        kind = item["kind"]

        if kind == "title":
            title = item["text"]
            i += 1
            continue

        if kind == "pair":
            worksheet_rows.append({
                "kind": "pair",
                "label": item["label"],
                "value": item["value"],
            })
            i += 1
            continue

        if kind == "nested_triple":
            section = item["section"]
            items: list[dict] = []
            while (
                i < len(parsed)
                and parsed[i]["kind"] == "nested_triple"
                and parsed[i]["section"] == section
            ):
                cur = parsed[i]
                items.append({
                    "label": cur["sub_label"],
                    "value": cur["value"],
                })
                i += 1
            worksheet_rows.append({
                "kind": "section_block",
                "section": section,
                "items": items,
            })
            continue

        if kind == "paired_block":
            worksheet_rows.append({
                "kind": "section_block",
                "section": item["label"],
                "items": [
                    {"label": p["sub_label"], "value": p["value"]}
                    for p in item["pairs"]
                ],
            })
            i += 1
            continue

        i += 1

    return title, worksheet_rows


def _sanitize_raw_table_for_client(table: Any) -> Any:
    """原始表格（list-of-lists）送學生端之前，套跟其他路徑同一組消毒。

    重用 `_strip_blank_answers` / `_strip_distractor_marks` —— 不要另寫一套。
    今天已經證明過：同一件事寫兩份，其中一份就會漏（干擾項移除先前只加在
    `rows`，`worksheet_rows` 那條漏掉，本機全綠而 staging 洩漏 39 處）。
    """
    if isinstance(table, str):
        return _strip_distractor_marks(_strip_blank_answers(table))
    if isinstance(table, list):
        return [_sanitize_raw_table_for_client(x) for x in table]
    if isinstance(table, dict):
        return {k: _sanitize_raw_table_for_client(v) for k, v in table.items()}
    return table


def _format_yaml_structure_table(table: list) -> dict:
    """Convert story_structure_table YAML list → API shape.

    YAML row formats:
      [title]                   → 1-cell display row (title of the whole table)
      [label, value]            → simple row (fill_blank if has 【…】, else display)
      [label, sub_label, sub_value]  → nested PSR row (merged by shared section label)
      [label, sub1, val1, sub2, val2, ...] → paired sub_rows under one section

    Returns rows for grading plus worksheet_rows for 紙本 table rendering when
    the source table has a title row or nested PSR blocks.
    """
    parsed = [
        item for raw in table
        if (item := _parse_yaml_table_row(raw)) is not None
    ]
    rows = _merge_parsed_to_structure_rows(parsed)
    title, worksheet_rows = _build_worksheet_rows(parsed)

    result: dict = {"rows": rows}
    has_nested = any(p["kind"] in ("nested_triple", "paired_block") for p in parsed)
    if title or has_nested or any(p["kind"] == "pair" for p in parsed):
        result["layout"] = "worksheet_table"
        if title:
            result["title"] = title
        if worksheet_rows:
            result["worksheet_rows"] = worksheet_rows
    return result


# ---------------------------------------------------------------------------
# Request / Response schemas for grading
# ---------------------------------------------------------------------------

class StructureAnswerItem(BaseModel):
    row_index: int
    sub_row_index: int | None = None
    blank_index: int | None = None
    value: str | None = None          # for fill_blank
    selected_options: list[int] | None = None  # for checkbox
    selected_option: int | None = None  # for inline_choice (one option index per blank)


class GradeStructureRequest(BaseModel):
    answers: list[StructureAnswerItem]

router = APIRouter(tags=["stories"])


@router.get("/stories", response_model=StoryListResponse)
def list_stories(
    grade: str | None = Query(None, max_length=10),
    genre: str | None = Query(None),
    category: str | None = Query(None),
    search: str | None = Query(None, max_length=100),
    page: int = Query(1, ge=1),
    page_size: int = Query(60, ge=1, le=300),
):
    """List published platform stories with optional filters.

    Returns all published platform stories with optional filters.

    Note: classroom-specific filtering is handled by
    GET /api/classrooms/{id}/texts and the frontend classroom library mode.
    """
    # `grade` used to be `int Field(ge=4, le=9)`, so a nonsense value was a 422. It is
    # a string now — the axis carries 文言文 and 品格教育 alongside the years — and a
    # free string would have quietly answered `grade=13` with an empty list, which
    # reads to the caller as "no lessons in year 13" rather than "there is no year 13".
    # Validate against the grades the corpus actually has, so the contract survives
    # the type change.
    if grade is not None:
        valid = set(get_available_grades())
        if grade not in valid:
            raise HTTPException(
                status_code=422,
                detail=f"Unknown grade {grade!r}. Valid: {sorted(valid)}",
            )

    results = search_lessons(grade=grade, genre=genre, category=category, search=search)

    total = len(results)
    start = (page - 1) * page_size
    page_results = results[start : start + page_size]

    return StoryListResponse(
        stories=[
            StoryListItem(
                id=s["id"],
                lesson_number=s["lesson_number"],
                title=s["title"],
                grade=s["grade"],
                grade_code=s["grade_code"],
                lesson_no=s.get("lesson_no"),
                series=s.get("series"),
                lesson_seq=s.get("lesson_seq"),
                genre=s["genre"],
                category=s["category"],
                char_count=s["char_count"],
                thumbnail_url=s["thumbnail_url"],
                reading_strategy=s["reading_strategy"],
                reading_strategy_explained=s.get("reading_strategy_explained"),
                # Not `key_reading_passages.get(grade_code)` — that table is
                # first-edition data keyed by catalogue position, so after the
                # renumber it matched the wrong lesson. See the detail route.
                has_key_reading=bool(s.get("key_reading")),
                # 一課多篇的篇次摘要（#2916）—— 後台的 QR 清單靠它一次展開，
                # 不必為 175 課各打一次詳情。
                part_rounds=s.get("part_rounds"),
                intro=(StoryIntroSchema(**s["intro"]) if s.get("intro") else None),
            )
            for s in page_results
        ],
        total=total,
        grades=get_available_grades(),
    )


# -- #3555: no answer key for anonymous callers ------------------------------
# GET /stories/{id} is public. Without a valid login it used to return every
# multiple-choice `answer` (871 MCQs in 176 of 179 lessons on staging,
# 2026-10-15). Anonymous callers now get the questions without `answer` /
# `explanation` (top level and every repeat round). A verified JWT — signature
# only, no DB round trip — still gets them, because the student renderers grade
# locally.
# #4154：逐選項說明的正解那句固定以「正確」開頭、依據句會指向答案所在，
# 對沒登入的人等於公布答案，所以跟 answer / explanation 一起拿掉。
_MCQ_ANSWER_KEYS = (
    "answer",
    "explanation",
    "option_explanations",
    "evidence_sentence",
    "evidence_paragraph",
)


# #4181：沒登入的人只會被放行到「讀全文做記號」「重點朗讀」，只用課文與朗讀資料。
# 習題類模組（語詞填空、聚光燈、文白比對、自我挑戰…）帶答案，對匿名一律拿掉；
# 登入學生照舊拿得到（學生端本機批改）。每個 StoryDetail 欄位都必須歸進下面兩組之一，
# 新增欄位沒歸類時 tests/test_anon_story_answers_4181.py 會紅，避免預設外洩。
_ANON_WITHHELD_FIELDS = frozenset({
    "fill_in_blank", "strategy_exercise", "spotlight_v2", "interactive_spotlight", "lesson_content",
    "story_structure_table", "story_structure_rows",
    "vocab_review", "word_matching", "sentence_matching", "self_challenge",
    "keypoints_followup_questions", "writing_practice",
})
_ANON_ALLOWED_FIELDS = frozenset({
    "id", "lesson_number", "title", "grade", "grade_code", "lesson_no", "series", "lesson_seq",
    "genre", "category", "char_count", "thumbnail_url", "reading_strategy",
    "reading_strategy_explained", "has_key_reading", "part_rounds", "intro", "lesson_uid",
    "paragraphs", "source_line", "inline_table", "inline_tables", "comparison_table", "summary_table",
    "underlined_terms", "vocabulary",
    "multiple_choice",  # 另由 _strip_mcq_answers 拿掉 answer / explanation 等
    "vocab_bank", "knowledge_video_url", "video_links", "reading_benchmark", "key_reading",
    "repeat_rounds",  # 匿名時由 _anon_rounds 白名單過濾（登入者照舊）
    "key_readings", "text_type", "source_file", "step_sequence", "reading_strategy_type",
    "layout_mode", "images", "manifest_sections", "worksheet_intro", "lesson_intro",
    "worksheet_pdf_url", "worksheet_docx_url", "worksheet_available", "tables", "resources",
    "classical_text", "modern_translation", "intro_guide", "goal_box",
    "self_check_before_reading", "cross_text_banner",
    "multi_text_parts",  # 匿名只留課文與朗讀（第 2、3 篇要讀），習題類鍵由 _anon_multi_text_parts 白名單過濾
})
# 多文本課與多輪課（repeat_rounds）的每一篇／每一輪自帶習題（理解題、重點表、聚光燈、語詞填空、
# 閱讀接力、摘要填空…），而且前端會把該輪的模組覆蓋到頂層用。匿名只要讀全文與朗讀，
# 所以這兩處用「白名單」：新增的模組預設不送，不靠黑名單追著補。
_ANON_ROUND_KEYS = frozenset({
    "full_text_annotate", "key_reading", "paragraphs", "underlined_terms", "vocabulary", "vocab_bank",
    "summary_table",
})
_ANON_PART_KEYS = frozenset({
    "part_no", "part_of", "lesson_heading", "課文作者", "學習單", "header_level", "header_material_form",
    "header_strategy", "header_part", "part_badge", "part_note", "title_line", "reading_prompt",
    "body", "key_reading",
})
_ANON_PART_BODY_KEYS = frozenset({
    "paragraphs", "paragraph_count", "running_char_counts", "inline_marked_terms", "underlined_terms",
    "summary_table",
})


def _deep_strip_answers(node):
    """摘要表要顯示給訪客讀（FullTextAnnotate 會畫），但挖空格的答案與教師版說明不能送。"""
    if isinstance(node, dict):
        return {
            k: _deep_strip_answers(v)
            for k, v in node.items()
            if not (k in ("answer", "answers", "answer_carrier") or (isinstance(k, str) and k.endswith("blanks")))
        }
    if isinstance(node, list):
        return [_deep_strip_answers(v) for v in node]
    return node


def _anon_round(mods):
    if not isinstance(mods, dict):
        return mods
    out = {k: v for k, v in mods.items() if k in _ANON_ROUND_KEYS}
    # 讀全文模組裡夾帶摘要表（blanks / answer / 教師版答案說明）；匿名只要段落與記號，不要摘要表
    if "summary_table" in out:
        out["summary_table"] = _deep_strip_answers(out["summary_table"])
    fta = out.get("full_text_annotate")
    if isinstance(fta, dict) and "summary_table" in fta:
        out["full_text_annotate"] = {**fta, "summary_table": _deep_strip_answers(fta["summary_table"])}
    return out


def _anon_rounds(rounds):
    if not rounds:
        return rounds
    return {slug: _anon_round(mods) for slug, mods in rounds.items()}


def _anon_multi_text_parts(parts):
    if not parts:
        return parts
    out = []
    for p in parts:
        if not isinstance(p, dict):
            out.append(p)
            continue
        q = {k: v for k, v in p.items() if k in _ANON_PART_KEYS}
        if isinstance(q.get("body"), dict):
            q["body"] = {k: v for k, v in q["body"].items() if k in _ANON_PART_BODY_KEYS}
            if "summary_table" in q["body"]:
                q["body"]["summary_table"] = _deep_strip_answers(q["body"]["summary_table"])
        out.append(q)
    return out


def _strip_mcq_answers(items):
    if not items:
        return items
    return [
        {k: v for k, v in q.items() if k not in _MCQ_ANSWER_KEYS} if isinstance(q, dict) else q
        for q in items
    ]


def _strip_round_mcq_answers(rounds):
    if not rounds:
        return rounds
    out = {}
    for slug, mods in rounds.items():
        if isinstance(mods, dict) and mods.get("multiple_choice"):
            mods = dict(mods)
            mods["multiple_choice"] = _strip_mcq_answers(mods["multiple_choice"])
        out[slug] = mods
    return out


def _has_valid_login(token: str | None) -> bool:
    if not token:
        return False
    try:
        return bool(decode_token(token).get("sub"))
    except Exception:
        return False


@router.get("/stories/{story_id}", response_model=StoryDetail)
def get_story(story_id: str, token: str | None = Depends(oauth2_scheme)):
    """Get full story detail by ID (lesson_number).

    Accepts a numeric string (e.g. "3") or L-prefixed format (e.g. "L06").
    Non-numeric or unknown IDs return 404.
    This prevents 422 errors when legacy sessions store slug-format story_slugs.
    """
    # Normalize slug: "L06" / "06" / "6" → "6"
    try:
        numeric_id = int(normalize_story_slug(story_id))
    except (ValueError, TypeError):
        raise HTTPException(status_code=404, detail="Story not found")
    story = get_lesson_by_id(numeric_id)
    if not story:
        raise HTTPException(status_code=404, detail="Story not found")

    # 重點朗讀指定段落。
    #
    # This looked the passage up by `grade_code` against
    # `data/key_reading_passages.yml` (#2562). That file is FIRST-EDITION data keyed
    # by catalogue position, and the second edition renumbered every lesson — so the
    # lookup kept succeeding and kept returning a DIFFERENT lesson's text. Live on
    # staging, G4-L10 《十秒的背後》 (a sprinter) was serving the first edition's
    # G4-L10, about giving up a seat on a bus. The student read the wrong lesson
    # aloud, and nothing anywhere reported an error.
    #
    # The file cannot be repaired by remapping: its entries carry only `passage` /
    # `tou_paragraph` / `needs_review` — no title, no uid, nothing that could
    # establish which lesson a passage belongs to. And the lesson body is absent for
    # all 175 lessons, so containment cannot be checked either. So it is not read.
    #
    # The passage exists in the second-edition DOCX (section 二 念順順) and belongs in
    # the uid tree beside spotlight.yml and keypoints.yml. Until it is extracted there,
    # a lesson simply has no key-reading passage — which is what
    # `content_known_gaps.yaml#key_reading_passages` records. Serving the wrong
    # passage is worse than serving none.
    key_reading = story.get("key_reading")

    logged_in = _has_valid_login(token)  # #3555
    spotlight, repeat_rounds = with_interactive_spotlight(
        story.get("lesson_uid"), story.get("repeat_rounds"))
    detail = StoryDetail(
        id=story["id"],
        lesson_number=story["lesson_number"],
        title=story["title"],
        grade=story["grade"],
        grade_code=story["grade_code"],
        lesson_uid=story.get("lesson_uid"),
        genre=story["genre"],
        category=story["category"],
        char_count=story["char_count"],
        source_line=story.get("source_line"),
        inline_table=story.get("inline_table"),
        inline_tables=story.get("inline_tables"),
        comparison_table=story.get("comparison_table"),
        summary_table=story.get("summary_table"),
        underlined_terms=story.get("underlined_terms"),
        thumbnail_url=story["thumbnail_url"],
        reading_strategy=story["reading_strategy"],
        reading_strategy_explained=story.get("reading_strategy_explained"),
        intro=(StoryIntroSchema(**story["intro"]) if story.get("intro") else None),
        paragraphs=story["paragraphs"],
        vocabulary=story["vocabulary"],
        fill_in_blank=story["fill_in_blank"],
        multiple_choice=story["multiple_choice"] if logged_in else _strip_mcq_answers(story["multiple_choice"]),  # #3555
        vocab_bank=story.get("vocab_bank"),
        knowledge_video_url=story.get("knowledge_video_url"),
        # Full video list (#1683): catalog has multiple videos; frontend KnowledgeStation renders all.
        video_links=story.get("video_links"),
        reading_benchmark=story["reading_benchmark"],
        key_reading=key_reading,  # 重點朗讀指定段 (#2559; #2562 對照表合併)
        text_type=story["text_type"],
        source_file=story["source_file"],
        strategy_exercise=story.get("strategy_exercise"),
        spotlight_v2=story.get("spotlight_v2"),
        interactive_spotlight=spotlight,
        step_sequence=story.get("step_sequence"),
        # Plugin-pattern dispatch fields (#1404):
        reading_strategy_type=story.get("reading_strategy_type") or "general",
        layout_mode=story.get("layout_mode") or "standard",
        # Image gallery for graphic-text layout (#1341)
        images=story.get("images") or [],
        # Worksheet metadata (#1434) — surface to API
        manifest_sections=story.get("manifest_sections"),
        # ⚠️ 這裡是**逐欄列舉**建 StoryDetail —— 沒有寫在這裡的欄位，
        #    後端算得再對也送不出去，而且不會有任何錯誤或紅燈。
        #    2026-08-25 實測：L0063 三輪的資料在 loader 裡都在，
        #    但 API 回應的 repeat_rounds 是空的，就是漏了這兩行。
        repeat_rounds=repeat_rounds if logged_in else _strip_round_mcq_answers(repeat_rounds),  # #3555
        key_readings=story.get("key_readings"),
        worksheet_intro=story.get("worksheet_intro"),
        # Lesson intro (#1443) — docx 說明/導讀 or excel fallback
        lesson_intro=story.get("lesson_intro"),
        # 紙本學習單 PDF (#1444)。
        # ⚠️ 一定要過 `_to_asset_proxy_url`：`lingoleap-assets` bucket 在 #2486 收成
        # private，直接送絕對 `storage.googleapis.com` URL 到瀏覽器就是 403。
        # legacy Layer1/Layer2 loader 裡有做這件事，**uid（v3）這條路徑原本沒有** ——
        # 現在不炸只是因為 uid tree 剛好 0 個檔帶絕對 URL，是資料乾淨不是程式擋著（#2748）。
        # 改寫器冪等：已經是 /assets/… 或空值原樣通過。
        worksheet_pdf_url=_to_asset_proxy_url(story.get("worksheet_pdf_url")),
        # Direct docx URL when soffice PDF conversion is broken (#2073)
        worksheet_docx_url=_to_asset_proxy_url(story.get("worksheet_docx_url")),
        # Role-gated teacher/student worksheet download availability (#3276).
        worksheet_available=get_worksheet_availability(story.get("lesson_uid")),
        # 紙本表格 (#1685) — extracted tables for 圖文表整合 lessons; None for others
        tables=story.get("tables"),
        # Story structure scaffold (#1683 item 4): YAML data for StoryStructure step.
        # story_structure_table: list-of-lists from docx parser (G7-L28/L29/L30).
        # story_structure_rows: AI-generated dict rows (richer shape). Both may be None.
        # ⚠️ 消毒過再送。這是 docx parser 的原始 list-of-lists，未經處理時
        # 帶著干擾項 `□②`（＝這個選項是錯的）與未挖空的答案 `【邊角球】`。
        # 2026-08-19 全庫：51 課有干擾項、148 課有未挖空答案，全在公開回應裡。
        #
        # 前端沒有讀它（只有管理員的 story-structure-lab），所以畫面上看不到 ——
        # 但開 devtools 就有。**「畫面上看不到」不是「沒有洩漏」。**
        # 這是同一天第七條答案外洩路徑，前六條各自在別的欄位。
        story_structure_table=_sanitize_raw_table_for_client(
            story.get("story_structure_table")
        ),
        story_structure_rows=story.get("story_structure_rows"),
        # Typed lesson_content contract (閱讀聚光燈 EDD, DARK). get_lesson_content is
        # flag-gated (default OFF → None) + fail-closed; adds NOTHING to this endpoint's
        # behaviour when the flag is off. This is the ONLY endpoint that supplies it.
        lesson_content=get_lesson_content(story),
        # 詞語複習的教師版找字表與知識補給站 (#2860) —— loader 早就載進 story dict，
        # 只是這個逐欄位列舉的 response 沒列它們，於是靜默掉在後端。
        vocab_review=story.get("vocab_review"),
        resources=story.get("resources"),
        # 文言文專屬模組 (#2752) — None for every non-文言文 lesson.
        classical_text=story.get("classical_text"),
        modern_translation=story.get("modern_translation"),
        word_matching=story.get("word_matching"),
        sentence_matching=story.get("sentence_matching"),
        self_challenge=story.get("self_challenge"),
        intro_guide=story.get("intro_guide"),
        # 目標策略框／讀前自我檢核 (#2752 Phase 2) — None for lessons without one.
        goal_box=story.get("goal_box"),
        self_check_before_reading=story.get("self_check_before_reading"),
        # 多文本合讀課 + 收尾書寫練習 (#2752 Phase 3) — None for lessons without one.
        multi_text_parts=story.get("multi_text_parts"),
        cross_text_banner=story.get("cross_text_banner"),
        keypoints_followup_questions=story.get("keypoints_followup_questions"),
        writing_practice=story.get("writing_practice"),
    )
    if not logged_in:  # #4181：匿名不送習題類模組
        update = {f: None for f in _ANON_WITHHELD_FIELDS}
        update["summary_table"] = _deep_strip_answers(detail.summary_table)
        update["multi_text_parts"] = _anon_multi_text_parts(detail.multi_text_parts)
        update["repeat_rounds"] = _anon_rounds(detail.repeat_rounds)
        detail = detail.model_copy(update=update)
    return detail


# ── ⑤ 文章重點表 AI endpoint (#615) ──────────────────────────────────────────

@router.get("/stories/{story_id}/structure")
async def get_story_structure(
    request: Request,
    story_id: str,
    p: str | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Generate AI story structure table (⑤ 文章重點表) for a lesson.

    Returns a list of rows with label/value (and optional sub_rows).
    Genre-aware: 記敘文 / 說明文 / 議論文 each get different templates.

    Requires authentication. Rate-limited to 5 req/min per user (cache miss only).
    Responses are cached in-memory for 24 h to avoid redundant Gemini calls.
    """
    try:
        numeric_id = int(normalize_story_slug(story_id))
    except (ValueError, TypeError):
        raise HTTPException(status_code=404, detail="Story not found")
    story = get_lesson_by_id(numeric_id)
    if not story:
        raise HTTPException(status_code=404, detail="Story not found")

    # `p` = 這一節自己的代號（#2930）。一課印好幾篇時不帶它，
    # 三篇會拿到同一份表 —— 而且共用同一個快取。
    from app.services.tts.lesson_mapping import _article_slug  # noqa: PLC0415

    round_table = None
    if p:
        article = _article_slug(story, p)
        round_table = ((story.get("repeat_rounds") or {}).get(article) or {}).get(
            "story_structure_table"
        )
    cache_key = _canonical_structure_cache_key(numeric_id, story, p)

    # ── YAML-first: use pre-stored structure data if available (#1377, #1398, #2205) ──
    # Priority 1: story_structure_table — DOCX/keypoints ground truth (preserves layout)
    yaml_table = round_table or story.get("story_structure_table")
    if yaml_table:
        result = _format_yaml_structure_table(yaml_table)
        # Store full structure (with answers) in cache for grading
        _set_cached_structure(cache_key, result)
        log_ai_usage(
            db,
            endpoint=f"/stories/{story_id}/structure",
            step="structure",
            student_id=current_user.id,
            story_id=story_id,
            story_title=story["title"],
            input_tokens=0,
            output_tokens=0,
            model="yaml",
            latency_ms=0,
            success=True,
            model_version=None,
            prompt_char_count=None,
            response_char_count=None,
            content_filtered=False,
            cache_hit=True,
            prompt_template_id="story_structure_yaml",
        )
        return _sanitize_structure_for_client(result)

    # Priority 2: story_structure_rows — AI-generated dict rows (checkbox fallback)
    yaml_rows = story.get("story_structure_rows")
    if yaml_rows and isinstance(yaml_rows, list):
        result = {"rows": yaml_rows}
        _set_cached_structure(cache_key, result)
        log_ai_usage(
            db,
            endpoint=f"/stories/{story_id}/structure",
            step="structure",
            student_id=current_user.id,
            story_id=story_id,
            story_title=story["title"],
            input_tokens=0,
            output_tokens=0,
            model="yaml",
            latency_ms=0,
            success=True,
            model_version=None,
            prompt_char_count=None,
            response_char_count=None,
            content_filtered=False,
            cache_hit=True,
            prompt_template_id="story_structure_rows_yaml",
        )
        return _sanitize_structure_for_client(result)

    # ── In-memory cache hit — return immediately without rate-limit quota ───
    cached = _get_cached_structure(cache_key)
    if cached is not None:
        return _sanitize_structure_for_client(cached)

    # ── Cache miss — enforce rate limit before calling AI ───────────────────
    rl_key = f"ai:{get_client_key(request)}"
    if not ai_rate_limiter.check(rl_key, max_requests=5, window_seconds=60):
        raise HTTPException(status_code=429, detail="AI endpoint rate limit exceeded. Please wait before retrying.")

    story_text = story.get("full_text") or "\n".join(story.get("paragraphs", []))
    start_time = time.monotonic()
    result = await generate_story_structure(
        story_title=story["title"],
        story_text=story_text,
        genre=story.get("genre"),
    )
    _set_cached_structure(cache_key, result)
    latency_ms = int((time.monotonic() - start_time) * 1000)

    # Track AI usage (Issue #874)
    usage = last_usage.get()
    log_ai_usage(
        db,
        endpoint=f"/stories/{story_id}/structure",
        step="structure",
        student_id=current_user.id,
        story_id=story_id,
        story_title=story["title"],
        input_tokens=usage.input_tokens if usage else 0,
        output_tokens=usage.output_tokens if usage else 0,
        model=usage.model if usage else "gemini-2.5-flash-lite",
        latency_ms=latency_ms,
        success=True,
        model_version=usage.model_version if usage else None,
        prompt_char_count=usage.prompt_char_count if usage else None,
        response_char_count=usage.response_char_count if usage else None,
        content_filtered=usage.content_filtered if usage else False,
        cache_hit=False,
        prompt_template_id="story_structure",
    )
    return _sanitize_structure_for_client(result)


# ── ⑤ 文章重點表 批改 endpoint (#1082) ────────────────────────────────────────

@router.post("/stories/{story_id}/structure/grade")
async def grade_story_structure_endpoint(
    request: Request,
    story_id: str,
    body: GradeStructureRequest,
    p: str | None = None,
    current_user: User = Depends(get_current_user),
):
    """Grade student answers for the interactive story structure table (#1082).

    Requires authentication. Uses the cached structure (must have called GET first).
    For fill_blank rows: fuzzy Chinese text match.
    For checkbox rows: exact index match against correct_options.

    Rate limited: 5 requests per minute per user/IP (Issue #1253).
    Returns {results: [...], score: 0-100}.
    """
    try:
        numeric_id = int(normalize_story_slug(story_id))
    except (ValueError, TypeError):
        raise HTTPException(status_code=404, detail="Story not found")
    story = get_lesson_by_id(numeric_id)
    if not story:
        raise HTTPException(status_code=404, detail="Story not found")

    # 批改要對**這一篇**的答案（#2930）；快取 key 與 GET 那支一致（必須用
    # 同一個 _canonical_structure_cache_key，否則這支永遠查不到 GET 存的）。
    cache_key = _canonical_structure_cache_key(numeric_id, story, p)
    cached = _get_cached_structure(cache_key)
    if cached is None:
        raise HTTPException(
            status_code=400,
            detail="Structure not yet generated. Call GET /api/stories/{story_id}/structure first.",
        )

    # Rate limit only after all early-return checks pass, so failed pre-flight requests don't burn quota
    rl_key = f"ai:{get_client_key(request)}"
    if not ai_rate_limiter.check(rl_key, max_requests=5, window_seconds=60):
        raise HTTPException(status_code=429, detail="AI endpoint rate limit exceeded. Please wait before retrying.")

    story_text = story.get("full_text") or "\n".join(story.get("paragraphs", []))
    answers_payload = [a.model_dump() for a in body.answers]
    result = await grade_story_structure(
        structure=cached,
        answers=answers_payload,
        story_text=story_text,
    )
    return result


# #4181 複審：注音對照表會把「每一段字」連欄位路徑一起送出，包含挖空答案與選擇題解析。
# 匿名（QR 訪客）只需要課名與讀全文、重點朗讀的段落；其餘一律不送（白名單，新模組預設不送）。
_ANON_ZHUYIN_FIRST = frozenset({
    "title", "series", "text_type", "genre", "intro", "goal_box", "paragraphs", "full_text_annotate",
    "key_reading", "manifest_sections", "reading_strategy", "reading_strategy_explained", "underlined_terms",
    "vocabulary", "classical_text", "modern_translation", "summary_table", "inline_tables", "resources",
    "video_links", "reading_benchmark", "repeat_rounds", "multi_text_parts",
})
_ANON_ZHUYIN_ANSWER_SEGS = frozenset({"answer", "answers", "answer_carrier", "explanation", "teacher_note", "blanks"})


def _anon_zhuyin_section_ok(section: str) -> bool:
    import re

    segs = [x for x in re.split(r"[.\[\]:#]+", (section or "").replace("served:", "")) if x]
    if not segs or segs[0] not in _ANON_ZHUYIN_FIRST:
        return False
    if any(x in _ANON_ZHUYIN_ANSWER_SEGS or x.endswith("_blanks") for x in segs):
        return False
    if segs[0] == "repeat_rounds":  # repeat_rounds.<slug>.<模組>...
        return len(segs) > 2 and segs[2] in _ANON_ROUND_KEYS
    if segs[0] == "multi_text_parts":  # multi_text_parts[i].<鍵>...
        if len(segs) < 3 or segs[2] not in _ANON_PART_KEYS:
            return False
        return segs[2] != "body" or (len(segs) > 3 and segs[3] in _ANON_PART_BODY_KEYS)
    return True


@router.get("/lessons/{lesson_uid}/zhuyin")
def get_lesson_zhuyin(lesson_uid: str, token: str | None = Depends(oauth2_scheme)):
    """這一課的逐字注音對照表（#3218）。

    ## 為什麼是後端給而不是前端算

    注音是**課文的一部分**，跟課文、重點表、聚光燈、生字一樣是內容。
    離線用多來源產出（字型的合法讀音集合 → 出貨的 `polyphonicProcessor.ts` →
    pypinyin 當兩岸分歧偵測器 → 教育部辭典裁決 → 人審），固化成表；
    執行期兩邊讀同一份 → **前後端不一致不可能存在**。

    回傳的是逐字**字型槽位**（`0000`/`ss01`…）而不是注音字串 ——
    畫面上的注音是靠字型的 IVS 變體渲染的（`zhuyinStringBuilder` 把槽位轉成
    U+E0100–E01EF 接在字後面），注音字串畫不出來。

    公開不需要登入：這跟 `/api/stories` 一樣是課文內容，而課文本來就是公開的。
    """
    from ..services.lesson_zhuyin import lesson_hard_chars, lesson_zhuyin_raw

    raw = lesson_zhuyin_raw(lesson_uid)
    if raw is None:
        raise HTTPException(status_code=404, detail="這一課還沒有注音對照表")
    # `hard` = 難字模式在「這個孩子還沒有錯字紀錄」時要標的字（#3247）。
    # 判定在後端是因為它要知道**這篇課文的年級**；前端只拿結果，不重算。
    # 有錯字紀錄時前端仍然優先用錯字（#3224），這裡是 fallback。
    hard = lesson_hard_chars(lesson_uid)
    texts = raw["texts"]
    if _has_valid_login(token):
        texts = texts + interactive_spotlight_zhuyin(lesson_uid)
    else:  # #4181：匿名不送習題與答案的注音段落
        texts = [t for t in texts if _anon_zhuyin_section_ok(t["section"])]
    return {
        "lesson_uid": raw["lesson_uid"],
        "hard": "".join(sorted(hard)) if hard is not None else "",
        "texts": [
            # `ssz` = 一槽一個字元的緊湊字串（#3230）：'.' = 預設槽、'1'..'5' = ss01..ss05。
            # 全庫 96.9% 的槽位是預設 —— 陣列版 53 MB，字串版 8.3 MB。
            # 位置語意不變：第 i 個字元 == 第 i 個 **UTF-16 單位**，與前端 `text[i]` 一致。
            {"section": t["section"], "slug": t["slug"], "idx": t["idx"],
             "text": t["text"], "n": t["n"], "ssz": t["ssz"]}
            for t in texts
        ],
    }

