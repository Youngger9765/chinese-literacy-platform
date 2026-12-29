"""Parse fill_blank / checkbox markers from story structure table cells."""

from __future__ import annotations

import re

_BLANK_RE = re.compile(r"【([^】]*)】")
_EMPTY_PAREN_RE = re.compile(r"[（(][\s　]*[）)]")
_CIRCLED_NUM_RE = re.compile(r"[①②③④⑤⑥⑦⑧⑨⑩]")
_MARKED_OPTION_RE = re.compile(r"[□☑][\s　]*[①②③④⑤⑥⑦⑧⑨⑩]")

# 一句話裡兩個以上空格、各自配一組選項時，`keypoints_to_structure.py` 的
# `_sentence_with_inline_choices` 會在句子後面接上這種標籤行——
# 「第一個空格：□①贏了 ②輸了」。這裡只認這一行的格式，不動句子本身。
_INLINE_SLOT_LINE_RE = re.compile(r"第([一二三四五六七八九十\d]+)個空格[：:]\s*(.+)")

# 學習單把「這題怎麼作答」寫在跟空格同一種括號裡：`（單選，請打勾）`、
# `（多選，請打勾）`。checkbox 目前不分單選/多選、一律可複選 —— 指示語寫
# 「單選」的欄位，畫面上照樣能勾出兩個以上（#2776）。
_SINGLE_SELECT_WORDS = ("單選",)
_MULTI_SELECT_WORDS = ("多選", "複選")

# 同一種括號裝了兩種完全不同的東西——答案（【上升】）和作答指示
# （【單選，請打勾】）。任何要「數真空格數」的地方都要先排除指示語，
# 否則指示語本身會被算成一格空格（跟前端 `isInstructionBlank` 同一道理）。
_INSTRUCTION_WORDS = ("單選", "多選", "複選", "勾選", "打勾")


def fill_blanks_in_text(text: str, blanks: list[dict]) -> str:
    """Replace ``__`` placeholders with ``【 answer 】`` using a blanks list."""
    out = text or ""
    for blank in blanks:
        answer = str(blank.get("answer", "")).strip()
        if "__" in out:
            out = out.replace("__", f"【 {answer} 】", 1)
        elif answer:
            out = f"{out}【 {answer} 】"
    return out


def parse_checkbox_options(text: str) -> dict | None:
    """Parse □-marked numbered options (□ = distractor).

    全部選項都對的複選題沒有任何 □ 可標，橋接器改用 ☑ 標正解 —— 只認 □ 的話
    整題會退成純文字，學生看到選項卻不能勾。
    """
    if not _MARKED_OPTION_RE.search(text) and not (
        "□" in text and _CIRCLED_NUM_RE.search(text)
    ):
        return None

    markers = list(_CIRCLED_NUM_RE.finditer(text))
    if not markers:
        return None

    options: list[str] = []
    correct_options: list[int] = []
    for i, match in enumerate(markers):
        start = match.start()
        end = markers[i + 1].start() if i + 1 < len(markers) else len(text)
        chunk = text[start:end].strip()
        prefix = text[max(0, start - 1) : start + 1]
        is_distractor = "□" in prefix or chunk.startswith("□")
        # chunk 的範圍是「這個圈號到**下一個**圈號」，所以尾巴會吃到下一項的 □。
        # 只 lstrip 會留下它 → 學生看到「積極的面對與復健 □」。
        # ⚠️ 尾巴那個 □ 是下一項的干擾項標記，而下一項是從**原始 text** 讀 prefix
        #    判斷的（見下方 is_distractor），所以在這裡拿掉不影響誰是正解。
        # chunk 也會吃到下一行開頭的引導字（「第二個空格：」）——
        # 那是**行內選擇**的群組標籤，不是這個選項的內容。
        # 不切的話學生看到的選項是「輸了\n第二個空格：」。
        # 換行之後若還有文字但沒有圈號，那段屬於下一組，不屬於這一項。
        chunk = chunk.split("\n")[0]
        clean = _CIRCLED_NUM_RE.sub("", chunk, count=1).strip(" \u3000□■☑▢").strip()
        if not clean:
            continue
        idx = len(options)
        options.append(clean)
        if not is_distractor:
            correct_options.append(idx)

    if not options:
        return None
    return {"options": options, "correct_options": correct_options}


# 第三種行內選擇寫法：選項直接寫在跟空格同一個中括號裡（#2786）。
# 例：`【□①多 ②少】`、`【☑①充足 □②少量】`、`【 □①憐憫　□②尊重　☑③偏見 】`
# 標記慣例跟 `parse_checkbox_options` 一致再加一個 `☑`：
#   ☑ = 答案、□ = 誘答、兩者都沒有 = 答案（legacy）
_BRACKET_CHOICE_RE = re.compile(r"【([^】]*[①②③④⑤⑥⑦⑧⑨⑩][^】]*)】")
_CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩"
_TICKS = "☑■✓"
_MARKS = "☑■✓□"


def parse_bracket_inline_choices(text: str) -> list[dict]:
    """把「選項寫在括號內」的每一組拆出來，回 [{options, correct_option}]。

    回空 list 代表這段文字不是這種寫法 —— 呼叫端要照舊走既有路徑，
    不要在這裡猜（猜錯會把一般勾選列改成 inline_choice）。
    """
    groups: list[dict] = []
    for m in _BRACKET_CHOICE_RE.finditer(text or ""):
        inner = m.group(1)
        # 每個選項 =（可選標記）+ 圈號 + 文字，文字讀到下一個「標記?+圈號」為止。
        items = re.findall(
            rf"([{_MARKS}]?)\s*([{_CIRCLED}])\s*(.*?)(?=[{_MARKS}]?\s*[{_CIRCLED}]|$)",
            inner,
            re.S,
        )
        opts = [txt.strip().strip("　 ").rstrip("".join(_MARKS)).strip() for _, _, txt in items]
        opts = [o for o in opts if o]
        if len(opts) < 2:
            continue
        marks = [mk for mk, _, _ in items]
        # ⛔ 一個標記都沒有 = 這段文字沒有告訴我們答案是哪個，**不可以猜**。
        # `（①緊張　②雀躍）（①肯定　②批評）` 這種（體-L* 常見）答案存在來源的
        # `內容_choices` 欄位裡，不在文字流；照 legacy「第一個沒 □ 的是答案」去套，
        # 第二組會判成「肯定」而正解是「批評」—— 把錯的標成對的比不標更糟。
        # 這種留給既有路徑處理，這裡不接手。
        if not any(marks):
            return []
        # ⚠️ `correct_option` 是 **0-based**（判分那邊是 `options[correct_idx]`，
        # 界限 `0 <= idx < len(options)`，見 ai_generation/story_structure.py）。
        # 我第一版寫成 1-based：兩選項的題目會把正解判成錯的，
        # 三選項且答案在最後一個的直接越界，學生永遠不可能答對。
        correct = next((i for i, mk in enumerate(marks) if mk in _TICKS), None)
        if correct is None:
            # legacy 慣例：有 □ 的是誘答，沒 □ 的那個是答案
            correct = next((i for i, mk in enumerate(marks) if not mk), 0)
        groups.append({"options": opts, "correct_option": correct})
    return groups


def strip_bracket_choices(text: str) -> str:
    """把括號內的選項換成乾淨的空格，句子留著。"""
    return _BRACKET_CHOICE_RE.sub("【\u3000\u3000\u3000】", text or "")


def parse_inline_choice_groups(text: str) -> list[dict] | None:
    """Parse one "第N個空格：①A ②B" line per sentence blank into its own
    small option set.

    A sentence can carry two or more blanks that each have their own tiny
    choice list (see `keypoints_to_structure._sentence_with_inline_choices`).
    The generic `parse_checkbox_options` scans the WHOLE text for circled
    numbers, so it flattens both groups into one option list and throws the
    sentence away in the process — the student sees four bare checkboxes
    with no idea which two go together, or that a sentence existed at all
    (#2776, L0011 "結果" / L0102 "對網紅實驗的批判", 2 lessons).

    Requires >= 2 matching lines — a single "第一個空格" line with no sibling
    means there is only one blank, which `parse_checkbox_options` already
    handles correctly as an ordinary checkbox.
    """
    groups: list[dict] = []
    for line in text.splitlines():
        m = _INLINE_SLOT_LINE_RE.match(line.strip())
        if not m:
            continue
        parsed = parse_checkbox_options(m.group(2))
        if parsed:
            # 標題寫的是「第 N 個空格」——那個 N 才是它對應的空格，
            # 不是它在這串 caption 裡的出現順序。一格同時有填空與選擇題時
            # 兩者會不一樣（#2785：句子是「填空、選擇、選擇」，caption 是第二、第三）。
            parsed = dict(parsed)
            parsed["slot"] = _ordinal_to_int(m.group(1))
            groups.append(parsed)
    return groups if len(groups) >= 2 else None


_CN_DIGITS = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
              "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def _ordinal_to_int(token: str) -> int:
    """「二」→ 2、「3」→ 3。認不得回 0（呼叫端會退回出現順序）。"""
    token = (token or "").strip()
    if token.isdigit():
        return int(token)
    return _CN_DIGITS.get(token, 0)


_CHOICE_ONLY_LINE_RE = re.compile(r"^[\s　□☑■]*[①②③④⑤⑥⑦⑧⑨⑩]")


def strip_inline_slot_lines(text: str) -> str:
    """Remove the "第N個空格：…" caption lines, keeping the sentence itself.

    Each blank gets its own inline picker rendered right where the blank
    already is (see `StoryStructureTable.tsx` InlineChoiceContent) — repeating
    the same choices as a trailing caption line is redundant once that picker
    exists, and it was what got flattened into one checkbox list before.
    """
    kept = [
        line for line in text.splitlines()
        if not _INLINE_SLOT_LINE_RE.match(line.strip())
    ]
    return "\n".join(kept).strip()


def detect_select_mode(text: str) -> str | None:
    """"單選" → exactly one option may be selected; "多選"/"複選" → several may.

    Returns None when the instruction doesn't say either way (older
    AI-generated rows never did) — the frontend keeps today's unconstrained
    multi-select behavior when this is absent, so leaving it unset is a
    no-op, not a silent downgrade.
    """
    if any(w in text for w in _SINGLE_SELECT_WORDS) and not any(
        w in text for w in _MULTI_SELECT_WORDS
    ):
        return "single"
    if any(w in text for w in _MULTI_SELECT_WORDS):
        return "multi"
    return None


def extract_blank_answers(text: str) -> list[str]:
    return [m.group(1).strip() for m in _BLANK_RE.finditer(text)]


def normalize_paren_blanks_to_brackets(text: str) -> str:
    """空的圓括號 （　） → 【　】。**括號裡有字的一律不動。**

    以前 `（文字）` 也會被當成「已填答案的空格」。那是第一版抽取器的記法；
    現行 175 課的重點表裡，659 個有字的圓括號全部是老師印的說明 ——
    （第一段）、（備戰東京奧運）、(1)、(單選)，沒有一個是空格。
    照轉的結果是畫面上畫不出來、計數器卻算進去：學生把看得到的都填完，
    提交鈕仍然是灰的（2026-12 全站掃描，56 課）。
    """
    return _EMPTY_PAREN_RE.sub("【　　　】", text or "")


def _is_instruction(inner: str) -> bool:
    return any(w in inner for w in _INSTRUCTION_WORDS)


def _slots(text: str) -> list[dict]:
    """這段文字裡每一個真空格，由左到右。選擇題空格帶 `options`，填空帶 `answer`。"""
    out: list[dict] = []
    for m in _BLANK_RE.finditer(text):
        if _is_instruction(m.group(1)):
            continue
        group = parse_bracket_inline_choices(m.group(0))
        out.append(group[0] if group else {"answer": m.group(1).strip()})
    return out


def _split_own_choice(text: str) -> tuple[str, str, dict | None]:
    """把「自成一行的勾選題」跟前後的句子拆開 → (選項上面的, 選項下面的, 選項)。"""
    masked = _BLANK_RE.sub(lambda m: "〇" * len(m.group(0)), text)
    if not (_MARKED_OPTION_RE.search(masked) or ("□" in masked and _CIRCLED_NUM_RE.search(masked))):
        return text, "", None
    lines, masked_lines = text.split("\n"), masked.split("\n")
    block: list[int] = []
    picked: list[int] = []
    for i, line in enumerate([*masked_lines, ""]):
        if _CHOICE_ONLY_LINE_RE.match(line):
            block.append(i)
            continue
        if any("□" in masked_lines[j] or "☑" in masked_lines[j] for j in block):
            picked += block
        block = []
    if picked:
        options = parse_checkbox_options("\n".join(lines[i] for i in picked))
        last = max(picked)
        stem = "\n".join(ln for i, ln in enumerate(lines[:last]) if i not in picked)
        after = "\n".join(lines[last + 1:])
    else:
        # 選項接在題幹後面、沒有換行
        first = _CIRCLED_NUM_RE.search(masked)
        start = first.start()
        while start and masked[start - 1] in "□☑ 　":
            start -= 1
        options, stem, after = parse_checkbox_options(text[start:]), text[:start], ""
    return (stem.strip(), after.strip(), options) if options else (text, "", None)


def _drop_repeated_choice_lines(text: str, inline_options: set[str]) -> str:
    """句子裡已經可以點的選項，句尾又印一次「①甲 ②乙」→ 拿掉那一行（#2786）。"""
    if not inline_options:
        return text

    def repeated(line: str) -> bool:
        if not _CHOICE_ONLY_LINE_RE.match(line):
            return False
        parts = [p.strip(" \u3000□☑■") for p in _CIRCLED_NUM_RE.split(line)]
        return {p for p in parts if p} <= inline_options

    return "\n".join(ln for ln in text.split("\n") if not repeated(ln)).strip()


def _fill_caption_slots(value: str) -> tuple[str, list[dict]] | None:
    """「第N個空格：□①甲 ②乙」這種標籤行 → 放回句子裡第 N 個空格。

    標題寫的是「第 N 個空格」——那個 N 才是它對應的空格，不是它出現的順序
    （#2785：句子是「填空、選擇、選擇」，標籤是第二、第三）。對不上就回 None，
    不猜配對。
    """
    groups = parse_inline_choice_groups(value)
    if not groups:
        return None
    sentence = strip_inline_slot_lines(value)
    slots = _slots(sentence)
    for order, g in enumerate(groups, 1):
        slot = g.get("slot") or order
        if not 1 <= slot <= len(slots):
            return None
        slots[slot - 1] = {
            "options": g["options"],
            "correct_option": g["correct_options"][0] if g["correct_options"] else 0,
        }
    return sentence, slots


def cell_to_structure_fields(label: str, value: str) -> dict:
    """Build a grading-friendly structure row from raw label + value strings.

    一格裡的每一個空格都有一個位置（列名的在前、內容的在後，由左到右），
    畫面照這個順序畫、計數照這個順序數、批改照這個順序對 —— 三邊共用同一份，
    才不會出現「看得到卻填不了」或「填完了卻說沒填完」。

        fill_blank     只有填空；答案在 `blank_hints`
        inline_choice  句子裡有選擇題空格（可以混填空）；每格在 `blanks`
        checkbox       自成一行的勾選題在 `options`；題幹在 `stem`，選項下面還有句子時在 `stem_after`；
                       題幹或列名裡若還有空格，一樣在 `blanks`
    """
    label_s = normalize_paren_blanks_to_brackets(label.strip())
    value_s = normalize_paren_blanks_to_brackets(value.strip())

    captioned = _fill_caption_slots(value_s)
    own: dict | None = None
    after = ""
    if captioned:
        sentence, value_slots = captioned
    else:
        sentence, after, own = _split_own_choice(value_s)
        value_slots = _slots(sentence) + _slots(after)

    inline_options = {o for s in value_slots for o in s.get("options") or []}
    sentence = _drop_repeated_choice_lines(sentence, inline_options)
    after = _drop_repeated_choice_lines(after, inline_options)
    if own:
        correct = own["correct_options"]
        if set(own["options"]) <= inline_options:
            # 同一組選項寫了兩次（句子裡一次、句尾一次），學生只需要看到一次
            own = None
        elif len(value_slots) == 1 and len(correct) == 1 and "options" not in value_slots[0] \
                and value_slots[0]["answer"] in ("", own["options"][correct[0]]):
            # 句子留了一個空格、後面給一組選項 → 選一個填進那個空格（#2750）
            value_slots = [{"options": own["options"], "correct_option": correct[0]}]
            own = None

    slots = _slots(label_s) + value_slots
    row: dict = {"label": strip_bracket_choices(label_s)}
    if own:
        row.update(value=value_s, interactive_type="checkbox",
                   options=own["options"], correct_options=own["correct_options"])
        select_mode = detect_select_mode(value_s) or detect_select_mode(label_s)
        if select_mode:
            row["select_mode"] = select_mode
        if sentence:
            row["stem"] = strip_bracket_choices(sentence)
        if after:
            row["stem_after"] = strip_bracket_choices(after)
        if slots:
            row["blanks"] = slots
        return row

    row["value"] = strip_bracket_choices("\n".join(t for t in (sentence, after) if t))
    if any("options" in s for s in slots):
        row.update(interactive_type="inline_choice", blanks=slots)
    elif slots:
        answers = [s["answer"] for s in slots]
        row.update(interactive_type="fill_blank", hint=answers[0], blank_hints=answers)
        if not value_slots:
            row["blank_in_label"] = True
    else:
        row["interactive_type"] = "display"
    return row
