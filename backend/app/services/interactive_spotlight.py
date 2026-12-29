"""互動聚光燈的讀取端 —— `backend/data/spotlight_interactive/<lesson_uid>.json`。

內容由 `scripts/build_interactive_spotlight.py` 從產品端編的課次資料轉出來，
不在 `data/lessons/` 底下，因為那裡的每一份檔都要對得回老師的原稿 DOCX，
這一份是另外設計過的（題目拆小步、三層提示、選錯時的回饋）。

⚠️ 裡面有答案。只給登入的人（`routes/stories.py` 的 `_ANON_WITHHELD_FIELDS`）。
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterator

logger = logging.getLogger(__name__)

DATA = Path(__file__).resolve().parents[2] / "data" / "spotlight_interactive"
_UID_RE = re.compile(r"^L\d+$")          # lesson_uid 會從網址進來，擋掉 `../`

#: 這些欄位的字不會畫到畫面上，所以不需要注音
_NOT_SHOWN = {"lesson_uid", "source_id", "kind", "key", "type", "src", "alt", "size", "layout",
              "style", "unit", "text_ref", "accept", "any", "tokens", "placeholder"}
_HAN = re.compile(r"[\u3400-\u9fff\U00020000-\U0003ffff]")


def _read(name: str) -> Any:
    path = DATA / name
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        # 壞掉時退回舊版聚光燈，不要讓整課打不開
        logger.warning("互動聚光燈讀取失敗：%s", name, exc_info=True)
        return None


@lru_cache(maxsize=64)
def interactive_spotlight(lesson_uid: str | None) -> dict | None:
    """這一課的互動聚光燈；沒有就回 None，前端會用舊版。"""
    if not lesson_uid or not _UID_RE.match(lesson_uid):
        return None
    return _read(f"{lesson_uid}.json")


def rounds(doc: dict) -> dict[str, dict]:
    """一課有兩個聚光燈步驟、各對一篇課文時：課文 slug → 只含那一篇大題的版本。"""
    slugs = dict.fromkeys(s["text_ref"] for s in doc["sections"] if s.get("text_ref"))
    return {slug: {**doc, "sections": [s for s in doc["sections"]
                                       if s.get("text_ref") in (None, slug)]}
            for slug in slugs}


def with_interactive_spotlight(lesson_uid: str | None, repeat_rounds: dict | None) -> tuple[dict | None, dict | None]:
    """這一課要送出去的 (聚光燈, repeat_rounds)。

    一課有兩個聚光燈步驟時，第一篇的放頂層、其餘的放進 `repeat_rounds[slug]` ——
    跟其他模組同一個放法，前端的 `scopeDetailToRound` 會自己挑。
    ⛔ `repeat_rounds` 是課程快取裡的同一份，只能複製、不能就地加。
    """
    doc = interactive_spotlight(lesson_uid)
    by_text = rounds(doc) if doc else {}
    if len(by_text) < 2:
        return doc, repeat_rounds
    first, *rest = by_text
    merged = dict(repeat_rounds or {})
    for slug in rest:
        merged[slug] = {**merged.get(slug, {}), "interactive_spotlight": by_text[slug]}
    return by_text[first], merged


def shown_texts(node: Any) -> Iterator[str]:
    """畫面上會出現、而且有中文字的每一個字串（含標記語法，原樣）。"""
    if isinstance(node, str):
        if _HAN.search(node):
            yield node
    elif isinstance(node, dict):
        for key, value in node.items():
            if key not in _NOT_SHOWN:
                yield from shown_texts(value)
    elif isinstance(node, list):
        for value in node:
            yield from shown_texts(value)


def text_id(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def utf16_length(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


@lru_cache(maxsize=64)
def interactive_spotlight_zhuyin(lesson_uid: str) -> list[dict]:
    """互動聚光燈的注音，形狀同 `/lessons/{uid}/zhuyin` 的 `texts`。

    檔案裡只存「文字的 id → 槽位」，文字從資料檔讀 —— 內容改了而注音沒重產的那一句，
    id 對不上，就不會有人拿到錯位的注音（那一句退回字型預設讀音，測試會紅）。
    """
    doc = interactive_spotlight(lesson_uid)
    if doc is None:
        return []
    slots = _read(f"{lesson_uid}.zhuyin.json") or {}
    texts = [(t, slots.get(text_id(t))) for t in dict.fromkeys(shown_texts(doc))]
    texts += [(row["text"], row["ssz"]) for row in _read("_ui.zhuyin.json") or []]
    rows = []
    for text, ssz in texts:
        n = utf16_length(text)
        if ssz is None or len(ssz) not in (0, n):
            continue
        rows.append({"section": "interactive_spotlight", "slug": None, "idx": len(rows),
                     "text": text, "n": n, "ssz": ssz or "." * n})
    return rows
