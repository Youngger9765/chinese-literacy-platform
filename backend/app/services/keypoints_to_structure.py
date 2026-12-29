"""keypoints_to_structure.py — 重點表 source bridge for the uid tree (#2683).

WHY THIS EXISTS
---------------
The 重點表 step calls ``/stories/{id}/structure``, which serves the teacher-authored
table from ``story["story_structure_table"]`` — a raw list-of-lists produced by the
first edition's ``_parsed_2026-05-01`` parser. Fall through that and the endpoint
asks an LLM to invent a table instead, which is both a cost and a fidelity loss: the
whole point of the extracted table is that it is what the teacher actually wrote.

The second-edition pipeline emits ``keypoints.yml`` per lesson, already parsed into
``{columns, rows[{label, value|sub_rows, blanks}], structure, title}``. So the uid
tree has the content but not the shape the route reads.

Rather than teach the route a second shape (two parsers for one table is how the
first edition's two-layer merge started), this converts the structured form BACK to
the raw list-of-lists and lets ``_format_yaml_structure_table`` stay the single
formatter. It is a lossless direction: the raw form is strictly less structured.

Round-trip rules, mirroring ``_parse_yaml_table_row``:
    title                              → ``[title]``
    {label, value}                     → ``[label, value]``
    {label, sub_rows:[{sub_label, template}]}
                                       → ``[label, sub1, tpl1, sub2, tpl2, …]``
Blanks are rendered back into their cell as ``【answer】``, which is the marker the
route's fill-blank detection looks for.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any, Optional

# The cell marker the route treats as a fill-in blank.
_BLANK_OPEN, _BLANK_CLOSE = "【", "】"

# A cell whose text is only underscores/whitespace is a placeholder for the blank
# that follows it, not content — the raw form carries the answer in the cell itself.
_PLACEHOLDER = set("_＿ 　")

# ─────────────────────────────────────────────────────────────────────────────
# 一格怎麼組出來（compose）
#
# 原稿把一格拆成好幾個欄位：句子在 `value`／`template`，填空答案在 `blanks`，
# 選項在 `options`／`*_choices`／`sub_questions`／`inline_choices`…。以前每種寫法
# 各走一條路，而且多半「選項那條」會把句子跟填空整段丟掉，於是同一格裡
# 又有填空又有選擇的課，學生看到的是殘缺的題目（2026-12 全站掃描：
# 82 個填空、37 組選擇題從來沒有出現在畫面上，也沒有任何錯誤訊息）。
#
# 現在只有 `_compose_cell` 這一條路，產出的記法只有三種，下游
# `story_structure_cell_parser` 認得的也就是這三種：
#     【答案】            填空
#     【□①甲 ②乙】      句子中間的單選（沒有 □ 的是答案）
#     □①甲 ②乙          自成一行的勾選題；全部都對時寫成 ☑①甲 ☑②乙
# ─────────────────────────────────────────────────────────────────────────────

# 老師留的空格。三種寫法：第一版抽取器寫底線、多模態抽取器寫 【　】、
# 原稿本來就印圓括號的寫 （　）。只有「裡面是空的」才算 —— `（段7-8）`、`(單選)`、
# `(1)` 都是印好的字。單一個底線不算，它會出現在一般文字裡。
_GAP = r"[_＿]{2,}|【[\s　]*】|[（(][\s　]*[)）]"
_GAP_RE = re.compile(_GAP)
_PAREN_GAP_RE = re.compile(r"[（(][\s　]*[)）]")
# 「(□內請填＞、＜或＝)」這類題目，空格就印成一個 □（L0132）。
_BOX_GAP_RE = re.compile(_GAP + r"|□(?![\s　]*[①②③④⑤⑥⑦⑧⑨⑩內])")

# 印好的 【…】（人名、書名、強調），不是空格。換成 〖…〗 之後下游就不會把它當成答案挖掉。
_PRINTED_BRACKET_RE = re.compile(r"【([^】①②③④⑤⑥⑦⑧⑨⑩]*[^】\s　①②③④⑤⑥⑦⑧⑨⑩][^】①②③④⑤⑥⑦⑧⑨⑩]*)】")

_CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩"
_MULTI_WORDS = ("多選", "複選")
_SINGLE_WORDS = ("單選",)
_INSTRUCTION_WORDS = (*_SINGLE_WORDS, *_MULTI_WORDS, "勾選", "打勾")
_CONTINUES = "，。、；：）)」』"
_SENTENCE_END = "。？！?!）)」』"


# 原稿印錯、案主已決定線上改掉的字。教材檔忠實於原稿、不動它（它和 DOCX 綁了雜湊證明），
# 所以改在這裡。⛔ 只收「案主看過、點頭」的，不是用來順手修句子的地方；
# `test_approved_wording_still_applies` 會在某一條已經對不到教材檔時提醒刪掉它。
APPROVED_WORDING: dict[str, str] = {
    # L0178 體-L14〈在看不見成長的日子中〉：同一句連印兩次。案主 2026-12-29 決定只留一次（#4208）
    "就可能開始，就可能開始": "就可能開始",
}


def _approved_wording(node: Any) -> Any:
    if isinstance(node, str):
        for printed, approved in APPROVED_WORDING.items():
            node = node.replace(printed, approved)
        return node
    if isinstance(node, Mapping):
        return {k: _approved_wording(v) for k, v in node.items()}
    if isinstance(node, list):
        return [_approved_wording(v) for v in node]
    return node


# 組句途中先用佔位符代表「這裡是一組選項」，全部排好才換成記法 —— 直接寫進去的話，
# 兩組長得一樣的選項（多／少、多／少）找第二組時會找到剛放好的第一組。
_TOKEN = "\ue000[0-9]+\ue001"
_TOKEN_RE = re.compile("\ue000([0-9]+)\ue001")


class _Choice:
    """一組選項。`correct` 是 0-based；`stem` 是它在句子裡跟在哪幾個字後面。"""

    __slots__ = ("options", "correct", "multi", "stem", "tail")

    def __init__(self, options: list[str], correct: set[int], *,
                 multi: bool = False, stem: str = "", tail: str = "") -> None:
        self.options, self.correct = options, correct
        self.multi = multi or len(correct) != 1
        self.stem, self.tail = stem, tail

    def notation(self) -> str:
        # 有錯的選項時照舊寫法：錯的加 □。全部都對的話沒有任何 □ 可加，
        # 偵測器會認不出這是選擇題（整列退成純文字、學生不能作答），所以改標 ☑。
        all_right = len(self.correct) == len(self.options)
        out = []
        for i, text in enumerate(self.options):
            mark = _CIRCLED[i] if i < len(_CIRCLED) else f"({i + 1})"
            box = "☑" if all_right else ("" if i in self.correct else "□")
            out.append(f"{box}{mark}{text}")
        return " ".join(out)

    def inline(self) -> str:
        return f"{_BLANK_OPEN}{self.notation()}{_BLANK_CLOSE}"


def _option_items(options: Any) -> list[tuple[str, str]]:
    """選項 → [(鍵, 文字)]。dict 依鍵排序，因為那個鍵就是學習單上印的編號。"""
    if isinstance(options, Mapping):
        def order(kv: tuple) -> tuple:
            k = str(kv[0]).strip()
            return (0, int(k), "") if k.isdigit() else (1, 0, k)
        return [(str(k).strip(), str(v)) for k, v in sorted(options.items(), key=order)]
    if isinstance(options, (list, tuple)):
        return [(str(i), str(v)) for i, v in enumerate(options, 1)]
    return []


def _answer_keys(answers: Any) -> set[str]:
    """`answer: 2`、`answer: [1, 3]`、`answers: [1, 3]` 都收成字串集合。"""
    if answers is None:
        return set()
    if not isinstance(answers, (list, tuple, set)):
        answers = [answers]
    return {str(a).strip() for a in answers}


def _tail_out_of_last_option(
        items: list[tuple[str, str]], stem: str) -> tuple[list[tuple[str, str]], str]:
    """句子的後半段被抄進最後一個選項 → 還給句子。

    原稿：「既然無路可退，就 ①正面迎擊 ②沮喪逃避，用成績證明自己。」
    教材檔的選項 2 是「沮喪逃避，用成績證明自己。」。判準是引號：題幹開了「 沒有關，
    而且只有最後一個選項帶著「，…。」（L0042，2026-12-29 對過原稿）。
    """
    m = re.fullmatch(r"([^，。]+)(，[^。]+。)」?", items[-1][1].strip()) if items else None
    if not m or stem.count("「") <= stem.count("」") or any("，" in t for _, t in items[:-1]):
        return items, ""
    return [*items[:-1], (items[-1][0], m.group(1))], f"{m.group(2)}」"


def _choice(options: Any, answers: Any, *, node: Any = None,
            stem: Any = "", tail: Any = "") -> Optional[_Choice]:
    items = _option_items(options)
    if not tail:
        items, tail = _tail_out_of_last_option(items, str(stem or ""))
    keys = _answer_keys(answers)
    if not items:
        return None
    correct = {i for i, (k, _) in enumerate(items) if k in keys or str(i + 1) in keys}
    multi = isinstance(node, Mapping) and (
        node.get("select") == "multi" or node.get("multi") is True)
    return _Choice([t.strip() for _, t in items], correct, multi=multi,
                   stem=str(stem or ""), tail=str(tail or ""))


def _choice_of(node: Mapping, *, stem_keys: tuple = ("stem", "locator", "label")) -> Optional[_Choice]:
    """`{options, answer(s), stem|locator|label, tail}` → `_Choice`。"""
    answers = node.get("answers")
    if answers is None:
        answers = node.get("answer")
    stem = next((node[k] for k in stem_keys if node.get(k)), "")
    return _choice(node.get("options"), answers, node=node, stem=stem, tail=node.get("tail"))


def _choices_in(seq: Any) -> list[_Choice]:
    if isinstance(seq, Mapping):
        seq = [seq]
    if not isinstance(seq, (list, tuple)):
        return []
    found = (_choice_of(n) for n in seq if isinstance(n, Mapping) and n.get("options"))
    return [c for c in found if c]


def _as_text(value: Any) -> str:
    """儲存格原文。

    ⛔ 絕不可以 `str()` 一個 mapping 或 list：印出來的是 Python 的 repr，裡面帶著
       `'answer': [1, 3]` —— 答案跟題目一起印給學生（L0004），或是整串
       `['1.小美看見…', '2.阿哲…']` 連方括號引號都在畫面上（L0167／L0168／L0169）。
       list 本來就是一行一題，用換行接起來就是它該有的樣子。
    """
    if value is None:
        return ""
    if isinstance(value, Mapping):
        return _render_node(value)
    if isinstance(value, (list, tuple)):
        return "\n".join(_as_text(v) for v in value)
    return str(value)


def _blank_list(blanks: Any) -> list[Mapping]:
    if isinstance(blanks, Mapping):
        blanks = [blanks]
    return [b for b in (blanks or []) if isinstance(b, Mapping)]


# 「表格內【】請填入(>、＝或<)」：這個【】是在說「空格」，不是空格（L0124）
_GAP_MENTION_RE = re.compile(r"【([\s　]*)】(?=請填)")


def _mark_printed(text: str) -> str:
    return _PRINTED_BRACKET_RE.sub(
        lambda m: m.group(0) if any(w in m.group(1) for w in _INSTRUCTION_WORDS)
        else f"〖{m.group(1)}〗", text)


def _split_blanks(blanks: Any) -> tuple[list[str], list[_Choice]]:
    """`blanks` 裡有的是填空答案，有的其實是選擇題（L0034／L0072 帶 `options`）。"""
    texts: list[str] = []
    choices: list[_Choice] = []
    for b in _blank_list(blanks):
        if b.get("options"):
            picked = _choice(b["options"], b.get("choice_index"))
            if picked:
                choices.append(picked)
            continue
        answer = str(b.get("answer", "")).strip()
        if answer:
            texts.append(answer)
    return texts, choices


def _printed_group_re(options: list[str]) -> re.Pattern:
    """這組選項「印在句子裡」的樣子：`（①甲　□②乙）`、`【☑①甲 □②乙】`、`□①甲 ②乙`。"""
    body = r"[\s　]*".join(
        rf"[□☑■☐]?[\s　]*[{_CIRCLED}][\s　]*{re.escape(o)}" for o in options)
    return re.compile(rf"(?P<open>[（(【][\s　]*)?{body}(?P<close>[\s　]*[)）】])?")


def _place_printed(text: str, choice: _Choice, token: str) -> tuple[str, bool]:
    """選項已經印在句子裡 → 原地換成可以點的那一種，不要在句尾再接一份。"""
    m = _printed_group_re(choice.options).search(text)
    if not m:
        return text, False
    start, end = m.span()
    if not (m.group("open") and m.group("close")):
        # 只有一邊有括號代表那個括號屬於句子，不屬於這組選項
        start = m.end("open") if m.group("open") else start
        end = m.start("close") if m.group("close") else end
    if choice.multi:
        before, after = text[:start], text[end:]
        note = _NOTE_RE.match(after)
        if after[note.end() if note else 0:].strip():
            # 選項後面還有句子 → 記住選項印在哪裡，「(複選)」留在選項上面
            if note:
                before, after = before.rstrip() + note.group(0).strip(), after[note.end():]
            return f"{before.rstrip()}\n{_OWN_LINE}\n{after.lstrip()}", True
        return re.sub(r"\n[\s　]*\n", "\n", before + after).strip("\n"), True
    return text[:start] + token + text[end:], True


_OWN_LINE = "\ue002"
_NOTE_RE = re.compile(rf"[\s　]*[（(][^（()）]*(?:{'|'.join(_INSTRUCTION_WORDS)})[^（()）]*[)）]")


def _own_line_position(text: str, choice: _Choice) -> str:
    """勾選清單跟在「它那一題」下面，不是整格的最後面。

    「1.…？(多選)⏎2.…⏎3.…」的選項是第 1 題的；排到第 3 題下面，學生看不出在選哪一題
    （L0042、L0023）。沒寫作答指示、或指示就在最後一行的，維持排在最後。
    """
    if _OWN_LINE in text:
        return text
    words = _MULTI_WORDS if choice.multi else _SINGLE_WORDS
    lines = text.split("\n")
    at = next((i for i, ln in enumerate(lines)
               if any(w in ln for w in words) and not _TOKEN_RE.search(ln)), None)
    if at is None or not "".join(lines[at + 1:]).strip():
        return text
    return "\n".join([*lines[:at + 1], _OWN_LINE, *lines[at + 1:]])


def _place_inline(text: str, choice: _Choice, token: str, n_text_blanks: int) -> Optional[str]:
    """把單選放回句子裡它該在的位置；放不進去回 None（呼叫端改成自成一行）。"""
    stem = re.split(r"【[^】]*】", choice.stem)[0].strip()
    if stem:
        pos = text.find(stem)
        if pos < 0:
            sep = "\n" if text.strip() else ""
            return f"{text}{sep}{stem}{token}{choice.tail}"
        end = pos + len(stem)
        # 「…佳恩（」這種 stem 連左括號一起抄，空格從那個括號算起
        at = end - 1 if stem[-1] in "（(" else end
        gap = _GAP_RE.match(text, at) or re.compile(rf"[\s　]*(?:{_GAP})").match(text, end)
        if gap:
            return text[:gap.start()] + token + text[gap.end():]
        rest = text[end:]
        tail = "" if rest.startswith(choice.tail) else choice.tail
        return text[:end] + token + tail + rest
    # 「一定是因為有著：⏎的童年。」：選項印在兩行中間（L0084）
    text = re.sub(r"：\n(?=的)", "：（　）", text, count=1)
    # 沒說在哪裡：圓括號的空格是留給選擇題的，方括號是填空。
    gap = _PAREN_GAP_RE.search(text)
    if gap is None:
        gaps = list(_GAP_RE.finditer(text))
        gap = gaps[-1] if len(gaps) > n_text_blanks else None
    if gap is not None:
        return text[:gap.start()] + token + text[gap.end():]
    if choice.tail:
        return text + token + choice.tail
    return None


def _has_sentence(text: str, choice: _Choice) -> bool:
    if choice.stem or choice.tail:
        return True
    rest = _GAP_RE.sub("", _printed_group_re(choice.options).sub("", text))
    return bool(re.sub(r"[（(][^（()）]*[)）]|[\s　]", "", rest))


def _join_tail(text: str, tail: str) -> str:
    """句子後面還有一段。接著講的（「，必須動手術。」）直接接，另起一段的換行。"""
    if not tail:
        return text
    if not text:
        return tail
    return text + tail if _is_continuation(text, tail) else f"{text}\n{tail}"


_OPTION_LINE_RE = re.compile(rf"(?:^|\n)[□☑]?[{_CIRCLED}][^\n]*$")


def _is_continuation(text: str, tail: str) -> bool:
    if _OPTION_LINE_RE.search(text):
        return False        # 上一行是選項，結語黏上去會變成最後一個選項的一部分（L0122）
    before = re.sub(rf"(?:【[^】]*】|{_TOKEN})$", "", text.rstrip())
    return tail[0] in _CONTINUES or (bool(before) and before[-1] not in _SENTENCE_END)


def _compose_cell(value: Any, blanks: Any = None, choices: Optional[list[_Choice]] = None,
                  *, tail: Any = "", tail_blanks: Any = None) -> str:
    """句子＋填空＋選擇題 → 一格文字。答案與選項放回它們在句子裡的位置。"""
    text = _GAP_MENTION_RE.sub(r"〖\1〗", _as_text(value))
    answers, from_blanks = _split_blanks(blanks)
    pending = from_blanks + list(choices or [])
    if answers and len(_GAP_RE.findall(text)) >= len(answers):
        # 空格數已經對得上答案，剩下那些有字的 【…】 就是印好的（L0151「【查核】與【檢驗】」）
        text = _mark_printed(text)

    def token(c: _Choice) -> str:
        return f"\ue000{pending.index(c)}\ue001"

    own_lines: list[str] = []
    own_choice: Optional[_Choice] = None
    waiting: list[_Choice] = []
    # 整格只有一題選擇、沒有句子可以放 → 自成一行，畫成勾選清單
    bare = len(pending) == 1 and not answers and not str(tail or "").strip() \
        and not _has_sentence(text, pending[0])
    for c in pending:
        text, printed = _place_printed(text, c, "" if bare else token(c))
        if printed and bare and not c.multi:
            own_lines.append(c.notation())
            continue
        if printed and c.multi:
            own_lines.append(c.notation())
            own_choice = c
        elif not printed:
            waiting.append(c)
    says_multi = any(w in text for w in _MULTI_WORDS) and not any(w in text for w in _SINGLE_WORDS)
    for c in waiting:
        placed = None
        if bare:
            text = _GAP_RE.sub("", text)
        elif not c.multi and (c.stem or not says_multi):
            placed = _place_inline(text, c, token(c), len(answers))
        if placed is None:
            if c.multi and len(_GAP_RE.findall(text)) > len(answers):
                # 「給人【　】的感覺。(請打勾，複選)」：那一格用勾的回答，不是用寫的
                text = _drop_last_gap(text)
            own_lines.append(c.notation())
            own_choice = c
        else:
            text = placed

    if len(own_lines) == 1 and not bare:
        text = _own_line_position(text, own_choice)
    text = _fill_gaps(text, answers)
    if _OWN_LINE in text:
        text = text.replace(_OWN_LINE, "\n".join(own_lines))
        own_lines = []
    extra = str(tail or "").strip()
    if extra:
        extra = _fill_gaps(extra, _split_blanks(tail_blanks)[0])
    if extra and own_lines and not _is_continuation(text, extra):
        # 選項屬於前半段，不可以跑到結語後面去
        text = "\n".join([text, *own_lines])
        own_lines = []
    text = _join_tail(text, extra)
    if own_lines:
        text = "\n".join(t for t in (text, *own_lines) if t.strip())
    return _TOKEN_RE.sub(lambda m: pending[int(m.group(1))].inline(), text)


def _drop_last_gap(text: str) -> str:
    gap = list(_GAP_RE.finditer(text))[-1]
    return f"{text[:gap.start()]}＿＿＿{text[gap.end():]}"


def _fill_gaps(text: str, answers: list[str]) -> str:
    """答案由左到右填回空格。

    多出來的空格留著（沒答案的空格是內容缺口，不是可以編的東西）；
    多出來的答案接在後面，因為丟掉它等於靜靜弄丟資料。
    """
    if not answers:
        return text
    if not text or set(text) <= _PLACEHOLDER:
        return "".join(f"{_BLANK_OPEN}{a}{_BLANK_CLOSE}" for a in answers)
    remaining = list(answers)

    def take(m: re.Match) -> str:
        return f"{_BLANK_OPEN}{remaining.pop(0)}{_BLANK_CLOSE}" if remaining else m.group(0)

    gap = _BOX_GAP_RE if "□內請填" in text else _GAP_RE
    out = gap.sub(take, text)
    return out + "".join(f"{_BLANK_OPEN}{a}{_BLANK_CLOSE}" for a in remaining)


def _render_cell(text: Any, blanks: Optional[list]) -> str:
    """只有句子跟填空的格子。"""
    if isinstance(text, Mapping):
        return _render_node(text, blanks)
    return _compose_cell(text, blanks)


def _compose_label(label: Any, blanks: Any = None) -> str:
    """列名。答案一定要走 `label_blanks`（I-4）；沒登記的 【…】 是印好的字。"""
    text = "" if label is None else str(label).strip()
    answers = _split_blanks(blanks)[0]
    if not answers:
        return _mark_printed(text)
    return _fill_gaps(text, answers)


# 一個節點的本文可能叫這幾個名字；`problem／solution／result` 是 L0012 把一格拆三句。
_BODY_KEYS = ("value", "template")
_SPLIT_BODY_KEYS = ("problem", "solution", "result")


def _node_body(node: Mapping) -> Any:
    for key in _BODY_KEYS:
        if node.get(key) is not None:
            return node[key]
    parts = [str(node[k]).strip() for k in _SPLIT_BODY_KEYS if node.get(k)]
    return "\n".join(parts) if parts else None


def _node_choices(node: Mapping) -> list[_Choice]:
    """掛在這個節點上的每一組選項，照原稿順序。"""
    out: list[_Choice] = []
    if node.get("options"):
        own = _choice_of(node, stem_keys=())
        if own:
            own.tail = ""        # 節點的 `tail` 是整格的結語，由 `_compose_cell` 處理
            out.append(own)
    out += _choices_in(node.get("inline_choices"))
    out += _choices_in(node.get("sub_items"))
    out += _choices_in(node.get("sub_questions"))
    out += _choices_in(node.get("tail_question"))
    return out


def _render_node(node: Mapping, blanks: Any = None, *, with_tail: bool = True) -> str:
    """`{prompt, value, instruction, blanks, options…, tail}` → 一格文字。

    ⛔ 不會印出 `answer` 本身。答案只以「哪個選項沒有 □」和「【…】」兩種記法表達，
       下游的消毒兩種都認得。
    """
    body = _as_text(_node_body(node))
    instruction = str(node.get("instruction") or "").strip()
    if instruction and instruction not in body:
        body = f"{body}\n{instruction}" if body and instruction[0] == "※" else f"{body}{instruction}"
    inner = node.get("blanks")
    choices = _node_choices(node)
    tail = str(node.get("tail") or "").strip() if with_tail else ""
    n_gaps = len(_GAP_RE.findall(body))
    if tail and len(choices) == 1 and not choices[0].multi and not choices[0].stem \
            and n_gaps <= len(_split_blanks(inner)[0]):
        # 「罹患了（骨癌／咽喉癌），必須動手術。」—— 選項夾在本文與結語中間
        body += "（　）"
    ordered = _ordering_question(node, body)
    if ordered:
        body, inner, choices = ordered
    if node.get("sub_table"):
        rendered = _compose_cell(body, inner if inner is not None else blanks, choices)
        rendered += _sub_table_lines(node["sub_table"])
        if tail:
            rendered += "\n" + _compose_cell(tail, _tail_blanks(node))
    else:
        rendered = _compose_cell(body, inner if inner is not None else blanks, choices,
                                 tail=tail, tail_blanks=_tail_blanks(node))
    return _with_prompt(node, rendered)


def _ordering_question(node: Mapping, body: str) -> Optional[tuple[str, list[dict], list]]:
    """排序題：「首先做【　】，接著是【　】…」，空格裡填的是選項代號（L0041）。

    `answers` 有順序，當成複選題的話每個選項都「對」，順序就不見了。
    """
    answers, items = node.get("answers"), _option_items(node.get("options"))
    if not isinstance(answers, list) or len(answers) < 2 or node.get("blanks") \
            or len(_GAP_RE.findall(body)) != len(answers):
        return None
    listing = "\n".join(f"{k}.{t}" for k, t in items)
    return f"{body}\n{listing}", [{"answer": str(a)} for a in answers], []


def _tail_blanks(node: Mapping) -> Any:
    return node.get("tail_blanks") if node.get("tail_blanks") is not None else node.get("tail_blank")


def _sub_table_lines(table: Any) -> str:
    """格子裡的比大小小表（L0124）：每列「成分：左【＞】右」。"""
    if not isinstance(table, Mapping):
        return ""
    head = next((str(c) for c in (table.get("columns") or [])), "")
    lines = []
    for r in table.get("rows") or []:
        if isinstance(r, Mapping) and r.get("answer") is not None:
            name = str(r.get(head) or "").strip()
            lines.append(f"{name}：{r.get('左', '')}{_BLANK_OPEN}{r['answer']}{_BLANK_CLOSE}{r.get('右', '')}")
    return "".join(f"\n{line}" for line in lines)


def _render_choice_cell(question: Mapping) -> str:
    """只有選項、沒有句子的格子。"""
    c = _choice_of(question, stem_keys=())
    return c.notation() if c else ""


def _text_only(value: Any) -> str:
    """區段標題那一格：只取得出文字，絕不帶答案。

    第一欄在原始形式裡是區段標題，而消毒只走 value 不走區段標題 —— 填了答案
    學生會直接看到（見 `_columns_to_structure_table` 的註解）。所以 mapping 進來時
    只挑純文字欄位，`options`／`blanks`／`answer` 一律不碰。
    """
    if isinstance(value, Mapping):
        for k in ("value", "template", "instruction", "text", "label"):
            v = value.get(k)
            if isinstance(v, str) and v.strip():
                return v.strip()
        return ""
    return str(value or "").strip()


def _sidecar(row: dict, column: str, suffix: str, *, is_last: bool = False) -> Any:
    """找 `column` 這一欄的旁掛資料（答案 / 選項）。

    正規寫法是 `{欄名}_blanks`（skill ⑥.7 已寫死），但已經抽出來的課有三種變體：

        事件_blanks        正規
        想法_blanks        長欄名縮寫（欄名是「面對失敗的想法」）
        故事結構_blank     單數
        blanks             裸的 —— 指的是主要內容欄（最後一欄）

    容錯放在這裡是**安全網不是機制**：`normalize_block_types.py` 會要求新抽的課用
    正規寫法。少了這層網，寫錯名字的後果是「答案沒填進去、畫面照樣出得來」——
    沒有任何錯誤訊息，只是那格永遠是空的。
    """
    singular = suffix[:-1] if suffix.endswith("s") else None
    best, best_len = None, -1
    for key, value in row.items():
        if not isinstance(key, str):
            continue
        for suf in (suffix, singular):
            if not suf or not key.endswith(suf):
                continue
            prefix = key[: -len(suf)]
            if prefix and prefix in column and len(prefix) > best_len:
                best, best_len = value, len(prefix)
    if best is not None:
        # 單數形只裝一筆，統一成 list，下游才不用分兩種情況。
        # ⚠️ 只對「空格」這種**一筆一個 dict** 的旁掛做。`_options` 的 dict
        #    **本身就是**選項表（`{1: 甲, 2: 乙}`），包成 list 之後
        #    `_render_choice_cell` 會把整張表當成「第一個選項的文字」，
        #    印出 `□①{1: '甲', 2: '乙'}` —— 9 課中招。
        if isinstance(best, dict) and suffix in ("_blanks", "_blank"):
            return [best]
        return best

    bare = row.get(suffix.lstrip("_"))
    return bare if (is_last and bare is not None) else None


def _with_prompt(node: Any, rendered: Any) -> Any:
    """把 `prompt`（題幹）接到**已經渲染好**的內容前面。

    `prompt` 承載的是題目在問什麼（「下列哪個是阿耀遇到的問題？(單選)」），
    而這個模組原本全檔沒讀過這個 key —— 於是題幹渲染成空字串，畫面上只剩選項，
    學生不知道在選什麼，而且不報錯。跟 `sub_label` 那個是同一族的靜默流失。

    ⚠️ 一定要接在**渲染之後**。`_render_cell` 會把答案填回文字裡的空格位置，
    先併字串的話，答案會跑進題幹的空格、而不是內容的空格 —— 那種錯位比原本的
    缺漏更難發現。

    沒有 `prompt` 就原樣回傳（含 None），所以對不帶 `prompt` 的資料是零影響。
    """
    if not isinstance(node, dict):
        return rendered
    stem = str(node.get("prompt") or "").strip()
    if not stem:
        return rendered
    body = "" if rendered is None else str(rendered).strip()
    return f"{stem}\n{body}" if body else stem


def _flatten_items(items: list) -> list[dict]:
    """`items[]`（可能還有 `sub_items[]`）攤平成 `[{sub_label, template}]`。

    原始 list-of-lists 只有兩層（區段 → 子項），沒有第三層。抽取到的第三層
    （L0003「天空的變化」底下還有兩個小項）用序號帶進子項標籤保留層級關係，
    而不是丟掉 —— 丟掉的話畫面上會少兩個空格，而且不會有人發現。

    回傳的 `template` 已經組好了（答案與選項都在裡面），`blanks` 一律是 None。
    """
    out: list[dict] = []

    def add(label: str, text: str) -> None:
        out.append({"sub_label": label, "template": text, "blanks": None})

    for item in items:
        if not isinstance(item, dict):
            continue
        label, blanks = _item_label(item)
        item = {**item, "blanks": blanks}
        subs = item.get("sub_items")
        if isinstance(item.get("table_rows"), list):
            out.extend(_table_rows_to_items(label, item))
            continue
        # 帶 `options` 的 sub_items 是句子中間的行內選擇，`_render_node` 會放回句子裡，
        # **不可以展開成獨立子列** —— 展開後學生看到「結果-1 □贏了 □輸了」，
        # 不知道對應母句的哪個空格（2026-08-19，Young：「你沒有認真做？」）。
        plain = [s for s in (subs or []) if isinstance(s, dict) and not s.get("options")] \
            if isinstance(subs, list) else []
        if plain:
            head = _with_prompt(item, _as_text(_node_body(item)).strip())
            if head:
                # 母項自己的文字（「天空的變化」）當第一個子項，不然那句話會消失。
                add(label, head)
            for sub in plain:
                inner = str(sub.get("index") or "").strip()
                add(f"{label}-{inner}" if inner else label, _render_node(sub))
            continue
        add(label, _render_node(item))
    return out


def _label_and_blanks(text: Any, node: Mapping) -> tuple[str, Any]:
    """`(填好答案的標籤, 剩給內容用的 blanks)`。"""
    blanks = node.get("blanks")
    if node.get("label_blanks"):
        return _compose_label(text, node["label_blanks"]), blanks
    label = _compose_label(text)
    n_label = len(_GAP_RE.findall(label))
    listed = _blank_list(blanks)
    if n_label and len(listed) >= n_label + len(_GAP_RE.findall(_as_text(_node_body(node)))):
        # 「嗜好：【　】」「【　】學」：答案記在這一列的 `blanks`，但空格在標籤裡
        # （L0163、L0032、L0090）。不分的話答案會被接到內容後面，標籤那格沒有答案。
        label = _fill_gaps(label, _split_blanks(listed[:n_label])[0])
        blanks = listed[n_label:]
    return label, blanks


def _item_label(item: Mapping) -> tuple[str, Any]:
    # `label` 放在最後：現行規格（skill §⑥.55b）叫抽取者用 `label` 寫子項名字，
    # 但這裡原本只讀 `sub_label`/`index` —— 於是照規格寫的每一課，子項名字
    # 都渲染成空字串（63 課、365 個），畫面上整欄空白而且不報錯。
    label, blanks = _label_and_blanks(
        item.get("sub_label") or item.get("index") or item.get("label") or "", item)
    # L0138 同一個小題兩隊各一格，隊名在 `team`；不帶的話兩列標籤一模一樣
    team = str(item.get("team") or "").strip()
    return (f"{label}\n{team}" if team else label), blanks


def _table_rows_to_items(label: str, item: Mapping) -> list[dict]:
    """格子裡的小表（L0144：1936 年 vs 2013 年的設備）→ 每列一個子項。"""
    cols = [str(c) for c in (item.get("table_columns") or [])]
    if not cols:
        return []
    out = [{"sub_label": label, "template": "／".join(cols[1:]), "blanks": None}]
    for r in item["table_rows"]:
        if not isinstance(r, Mapping):
            continue
        cells = [f"{c}：{_compose_cell(r.get(c), r.get(f'{c}_blanks'))}" for c in cols[1:] if r.get(c)]
        out.append({"sub_label": _compose_label(r.get(cols[0]), r.get(f"{cols[0]}_blanks")),
                    "template": "\n".join(cells), "blanks": None})
    return out


def _matching_to_items(matching: Any) -> list[dict]:
    """連連看 → 左邊每一項各一題單選，選項是右邊那一欄。"""
    if not isinstance(matching, Mapping):
        return []
    left, right = _option_items(matching.get("left")), matching.get("right")
    answer = matching.get("answer")
    if not left or not right or not isinstance(answer, Mapping):
        return []
    picked = {str(k).strip(): v for k, v in answer.items()}
    head = "　".join(str(matching.get(k) or "").strip() for k in ("left_header", "right_header"))
    out = [{"sub_label": "", "template": f"{str(matching.get('instruction') or '').strip()}\n{head}".strip(),
            "blanks": None}]
    for key, text in left:
        c = _choice(right, picked.get(key))
        if c:
            out.append({"sub_label": key, "template": f"{text}(單選)\n{c.notation()}", "blanks": None})
    return out


# 欄位表裡「不是一欄內容」的鍵：旁掛資料、抽取註記。
_SIDECAR_SUFFIXES = ("_blanks", "_blank", "_choices", "_multi_answer", "_options", "_answer",
                     "_answers", "_sub_items", "_items", "_sub_questions", "_free_answer",
                     "_colspan", "_source_text", "note")
_ROW_META_KEYS = ("blanks", "items", "sub_rows", "sub_items", "tail", "tail_blank",
                  "subheader", "answer_carrier", "options", "answer", "answers", "select", "value")


def _column_choices(row: dict, key: str, *, is_last: bool) -> list[_Choice]:
    """這一欄掛著的每一組選項。"""
    out: list[_Choice] = []
    options = _sidecar(row, key, "_options", is_last=is_last)
    # 規格（skill §⑥.55b）寫的是 `{欄名}_answer` / `{欄名}_answers`；`_answers` 這個
    # suffix 的單數退路（見 `_sidecar`）順帶把 `_answer` 也收進來。
    answers = _sidecar(row, key, "_answers", is_last=is_last)
    if answers is None:
        answers = _sidecar(row, key, "_multi_answer", is_last=is_last)
    if not options and _answer_keys(answers) and isinstance(row.get(key), str):
        # 選項只印在本文裡、沒有另外列（L0174「①自責…②認為…③覺得…」）
        options = re.findall(rf"^[\s　]*[□☑■]?[{_CIRCLED}][\s　]*(.+?)[\s　]*$", row[key], re.M)
    c = _choice(options, answers)
    if c:
        out.append(c)
    for suffix in ("_choices", "_sub_items", "_items", "_sub_questions"):
        out += _choices_in(_sidecar(row, key, suffix, is_last=is_last))
    return out


def _columns_to_structure_table(kp: dict) -> Optional[list[list[str]]]:
    """欄位式重點表（多模態抽取的形狀）→ 原始 list-of-lists。

    形狀長這樣，第一欄是段落/主角，其餘每欄是一個子項：

        columns: [主角, 事件, 面對失敗的想法]
        rows:
          - 主角: 小齊（1～3段）
            事件: 1.…輪到小齊站上【　】。2.小齊（①被投手三振 □②擊出安打）…
            事件_blanks:  [{answer: 打擊區}]
            事件_choices: [{options: [被投手三振, 擊出安打], answer: 1}]

    為什麼要接這一層：不接的話，`_format_yaml_structure_table` 讀不到任何 label／
    value，整張表變成 5 列空的 display 列 —— 畫面上是一張空表格，而且**學生不能作答**。
    2026-08-17 v3 換上去之後就是這個狀態，逐字門、拆模組、聚光燈 render 全綠，
    只有 keypoints manifest 那道 ratchet 因為 `interaction_profile` 掉成
    `display_only` 才叫出來。
    """
    columns = [str(c) for c in (kp.get("columns") or []) if str(c).strip()]
    rows_in = kp.get("rows")
    if len(columns) < 2 or not isinstance(rows_in, list) or not rows_in:
        return None

    out: list[list[str]] = []
    head = columns[0]
    rest: list[tuple[str, str]] = [(c, c) for c in columns[1:]]      # (row 的鍵, 顯示的欄名)
    # ⚠️ `columns` 的名字不一定對得上 row 的 key。L0004 的 columns 是中文
    #    （段落／事件／感受），row 的 key 卻是英文（paragraph／event／feeling）——
    #    照名字查一個都查不到，整張表變成空的，而且**不會報錯**。
    #    對不上就改用 row 自己的 key（照原序，扣掉旁掛欄位），欄名仍用 columns 顯示。
    sample = next((r for r in rows_in if isinstance(r, dict)), {})
    if sample and not any(c in sample for c in columns):
        keys = [k for k in sample
                if isinstance(k, str)
                and not any(k.endswith(suf) for suf in ("_blanks", "_blank", "_choices",
                                                        "_multi_answer", "_options"))
                and k not in ("blanks", "items", "sub_rows", "sub_items", "tail", "tail_blank")]
        if len(keys) >= 2:
            head = keys[0]
            # 顯示用的欄名還是照 columns（那是教材印的），只有取值改用實際 key
            rest = list(zip(keys[1:], columns[1:] + keys[len(columns):]))
    known = {head, *(k for k, _ in rest)}
    bank = kp.get("option_bank")
    header, rest = _header_with_blank(kp.get("header_row"), head, rest)
    if header:
        out.append(header)

    for row in rows_in:
        if not isinstance(row, dict):
            continue
        # 第一欄是「區段標題」。答案可以填進來：學生端的消毒現在也走區段標題
        # （`_sanitize_structure_for_client`）。以前沒走，2026-08-17 preview 實測
        # 文-L6 的第一格印出「【起因】/案由」，只好整欄不填 —— 代價是那一格
        # 變成看得到、填不了的空格。
        cells = [_head_cell(row, head)]
        if _node_body(row) is not None and not any(k in row for k, _ in rest):
            # 橫跨整列的那一格寫在 `value`（L0004「統整」）
            out.append([cells[0], _render_node(row)])
            continue
        filled = [k for k, _ in rest if row.get(k) is not None]
        merged = bool(row.get("merged_note")) and len(filled) == 1
        # 有些列多一欄、沒寫進 `columns`（L0178 的「子題：林詩翔」）
        extra = [(k, k) for k, v in row.items()
                 if isinstance(k, str) and k not in known and k not in _ROW_META_KEYS
                 and not k.endswith(_SIDECAR_SUFFIXES) and isinstance(v, str)
                 and not k.isascii()]
        for i, (key, shown) in enumerate([*extra, *rest]):
            is_last = i == len(extra) + len(rest) - 1
            text = row.get(key)
            choices = _column_choices(row, key, is_last=is_last)
            blanks = _sidecar(row, key, "_blanks", is_last=is_last)
            answer_only = None
            if text is None and not choices:
                # 欄名本身拿不到值、也沒有選項時，答案多半掛在 `{欄名}_answer`
                # （matrix 佈局）。包成 `【答案】` 才會挖成空格 —— 不包的話答案原封不動
                # 印在學生畫面上（#2930）。
                answer_only = row.get(f"{key}_answer", row.get(f"{key}_answers"))
                if answer_only is None:
                    continue
            cells.append(shown)
            if answer_only is not None or key.endswith(("_answer", "_answers")):
                # 後者是 fallback 用 row 自己的 key 時，那一欄本身就是答案欄
                t = _text_only(answer_only if answer_only is not None else text)
                cells.append(f"【{t}】" if t else "【　】")
                continue
            # 配對題：整份共用一組選項，收在 `option_bank`，而這一格放的是**答案代號**。
            # 當純文字送出去的話答案代號全印在學生眼前（L0016 八題的 A–H）。
            if isinstance(bank, dict) and str(text).strip() in bank:
                cells.append(_render_choice_cell({"options": bank, "answer": str(text).strip()}))
                continue
            if isinstance(text, Mapping):
                cells.append(_render_node(text))
                continue
            body = _as_text(text)
            if row.get(f"{key}_free_answer"):
                body += "【　】"          # 開放題：給一格寫，不計分（沒有標準答案）
            cells.append(_compose_cell(body, blanks, choices))
        if merged and len(cells) == 3:
            # 原稿跨欄合併（L0120「結論」）：不屬於任何一欄，不可以掛在某個欄名底下
            cells = [cells[0], cells[2]]
        if len(cells) >= 2:
            out.append(cells)
    return out or None


def _header_with_blank(header: Any, head: str, rest: list[tuple[str, str]]) \
        -> tuple[Optional[list[str]], list[tuple[str, str]]]:
    """欄名自己就是空格（L0120：「超自然事件｜【　】｜鬼壓床」）→ (表頭列, 改過的欄名)。

    畫面把每一欄轉成一列、欄名印在每一列前面，照印的話答案就在旁邊。所以多畫一列
    表頭讓學生填，底下各列改用 ①② 對回表頭的那一欄。
    """
    if not isinstance(header, Mapping) or not any(header.get(f"{k}_blanks") for k, _ in rest):
        return None, rest
    cells, named = [_text_only(header.get(head)) or head], []
    for i, (key, shown) in enumerate(rest):
        blanks = header.get(f"{key}_blanks")
        cells += [_CIRCLED[i], _compose_cell(header.get(key), blanks) if blanks else shown]
        named.append((key, _CIRCLED[i] if blanks else f"{_CIRCLED[i]}{shown}"))
    return cells, named


def _head_cell(row: dict, head: str) -> str:
    value = row.get(head)
    if isinstance(value, Mapping):
        return _text_only(value)
    blanks = row.get(f"{head}_blanks")
    if blanks is None:
        blanks = row.get(f"{head}_blank")
    return _compose_label(value, blanks)


def _line_row(text: Any, blanks: Any = None, label: str = "") -> list[str]:
    """整列一句話 → `[標籤, 內容]`。「主題：【　】的關鍵」在冒號切開。"""
    s = _fill_gaps(str(text or "").strip(), _split_blanks(blanks)[0])
    if not label:
        head, colon, body = s.partition("：")
        if colon and body.strip() and "【" not in head and len(head) <= 8:
            return [head.strip(), body.strip()]
    return [label, s]


def _opening_rows(kp: dict) -> list[list[str]]:
    """標題底下、第一列之前那一行：主題／大主題。"""
    out = []
    for key, blanks in (("theme", "theme_blanks"), ("topic_cell", "topic_blanks")):
        if kp.get(key):
            out.append(_line_row(kp[key], kp.get(blanks)))
    if kp.get("main_topic"):
        out.append(_line_row(kp["main_topic"], label=str(kp.get("main_topic_label") or "")))
    return out


def _closing_rows(kp: dict) -> list[list[str]]:
    """最後一列之後、仍屬於這張表的：總結、結語、星號題、連連看。

    不接的話整題連題幹都不會出現在畫面上，而且不報錯。
    """
    out: list[list[str]] = []
    if kp.get("summary"):
        out.append(_line_row(kp["summary"], kp.get("summary_blanks"),
                             label=str(kp.get("summary_label") or "")))
    questions = kp.get("tail_questions") or []
    if isinstance(kp.get("tail_question"), Mapping):
        questions = [*questions, kp["tail_question"]]
    for q in questions:
        if not isinstance(q, Mapping):
            continue
        stem = str(q.get("stem") or q.get("prompt") or "").strip()
        if not stem:
            continue
        star = "★ " if q.get("star") else ""
        lead = str(q.get("instruction") or "").strip()
        body = _render_choice_cell(q)
        if q.get("stem"):
            body = _with_prompt(q, body)
        out.append([star + (f"{lead}\n{stem}" if lead else stem), body])
    tail = kp.get("tail")
    if isinstance(tail, Mapping):
        out.append([_compose_label(tail.get("label")), _render_node(tail)])
    elif tail:
        out.append(_line_row(tail, _tail_blanks(kp)))
    items = _matching_to_items(kp.get("matching"))
    if items:
        out.append(_section("連連看", items))
    out += _exercise_rows(kp.get("exercise"))
    notes = [n for n in kp.get("footnotes") or [] if isinstance(n, Mapping)]
    if notes:
        out.append(["註釋", "\n".join(f"{n.get('no', '')}.{n.get('term', '')}：{n.get('text', '')}"
                                      for n in notes)])
    return out


def _exercise_rows(exercise: Any) -> list[list[str]]:
    """表格下面的小試身手（L0137）：每個假設一塊，底下是驗證方式／結果／結論。"""
    if not isinstance(exercise, Mapping):
        return []
    names = dict(zip(("problem", "hypothesis", "verify", "result", "conclusion"),
                     exercise.get("row_labels") or []))
    out = [[str(exercise.get("instruction") or "").strip(),
            f"{exercise.get('summary_line') or ''}\n{exercise.get('problem') or ''}".strip()]]
    for col in exercise.get("columns") or []:
        cells = [str(col.get("hypothesis") or "")]
        for key in ("verify", "result", "conclusion"):
            choice = _choice(col.get(f"{key}_options"), col.get(f"{key}_answer"))
            text = choice.notation() if choice else str(col.get(key) or "")
            if text:
                cells += [str(names.get(key) or ""), text]
        out.append(cells)
    return out


def _section(label: str, items: list[dict]) -> list[str]:
    cells = [label]
    for it in items:
        cells += [str(it.get("sub_label") or "").strip(),
                  _render_cell(it.get("template") if it.get("template") is not None
                               else it.get("value"), it.get("blanks"))]
    return cells


def _row_label(row: Mapping) -> tuple[str, Any]:
    if row.get("row_label_blank"):
        # L0029：左欄整格是空格，`label` 只是抽取者寫的位置說明「（左欄第1格）」
        label = _fill_gaps(str(row["row_label_blank"]), _split_blanks(row.get("row_label_blanks"))[0])
        blanks = row.get("blanks")
    else:
        label, blanks = _label_and_blanks(row.get("label"), row)
    for key in ("paragraph_range", "sub_label", "hint"):
        note = str(row.get(key) or "").strip()
        if note:
            label = f"{label}\n{note}"
    return label, blanks


def keypoints_to_structure_table(keypoints: Any) -> Optional[list[list[str]]]:
    """Structured keypoints → the raw ``story_structure_table`` list-of-lists.

    Returns None when there is nothing usable, so callers can fall through exactly
    as they did when the field was absent — never an empty table, which would render
    as a stripped-down 重點表 and look like content rather than a gap.
    """
    if not isinstance(keypoints, dict):
        return None
    kp = keypoints.get("keypoints") if "keypoints" in keypoints else keypoints
    if not isinstance(kp, dict):
        return None
    kp = _approved_wording(kp)
    rows_in = kp.get("rows")
    if not isinstance(rows_in, list) or not rows_in:
        return None

    out: list[list[str]] = []
    title = str(kp.get("title") or "").strip()
    if title:
        out.append([title])
    opening = _opening_rows(kp)

    # 欄位式（多模態抽取）跟 label/sub_rows 式（第一版）兩種形狀都要收。
    # 判準用「列裡有沒有 label」而不是「有沒有 columns」—— 兩種形狀都可能有 columns。
    if not any(isinstance(r, dict) and r.get("label") for r in rows_in):
        table = _columns_to_structure_table(kp)
        if table:
            return [*out, *opening, *table, *_closing_rows(kp)]

    body: list[list[str]] = []
    for row in rows_in:
        if isinstance(row, dict):
            body += _list_row(row)
    if not body:
        return out or None
    return [*out, *opening, *body, *_closing_rows(kp)]


def _list_row(row: dict) -> list[list[str]]:
    label, blanks = _row_label(row)
    # `items` 是 `sub_rows` 的別名（多模態抽取寫 items，第一版寫 sub_rows），
    # 兩者同義。不認得的話整列只剩 label，底下的小題全部不見。
    subs = row.get("sub_rows") or row.get("items")
    items = _flatten_items(subs) if isinstance(subs, list) else []
    items += _matching_to_items(row.get("matching"))
    tail = str(row.get("tail") or "").strip()
    if items:
        # 這一列自己也有話要說時，放成第一個子項；結語放成最後一個
        lead = _render_node({**row, "blanks": blanks, "instruction": None}, with_tail=False) \
            if _node_body(row) is not None else str(row.get("lead") or "").strip()
        if lead:
            items.insert(0, {"sub_label": "", "template": lead, "blanks": None})
        if tail:
            items.append({"sub_label": "", "template": _compose_cell(tail, _tail_blanks(row)),
                          "blanks": None})
        note = str(row.get("instruction") or "").strip()
        return [_section(f"{label}\n{note}" if note else label, items)]

    text = _render_node({**row, "blanks": blanks}, with_tail=False)
    rows: list[list[str]]
    if tail and _is_continuation(text, tail):
        text, tail = text + _compose_cell(tail, _tail_blanks(row)), ""
    # `group` 是左邊縱向合併的那一格（L0119「再相遇」管五列）
    group = str(row.get("group") or "").strip()
    rows = [[group, label, text] if group else [label, text]]
    if tail:
        # 主要內容之後另起一段的結語，自己成一列
        rows.append([label, _compose_cell(tail, _tail_blanks(row))])
    return rows
