#!/usr/bin/env python3
"""互動聚光燈的注音 → `backend/data/spotlight_interactive/<uid>.zhuyin.json`

    python3 backend/scripts/generate_interactive_spotlight_zhuyin.py [L0001 …]

讀音照逐課注音表同一套來源（`generate_lesson_zhuyin.py`：出貨的選擇器 → 「和」「相」裁決），
再多一層：**同樣的上下文在現有 179 課的注音表裡讀過什麼，就照那個讀**。那些表的破音字
逐筆校過（#3269），這裡的題目大多是課文裡的句子，校過的讀音直接沿用。

兩個跟課文不一樣的地方：
  - 字串裡有標記（`**粗體**`、`{甲|*乙}`、`{{答案}}`）。先拿掉再問讀音，槽位再放回原字串的位置，
    前端用**原字串**查表、照位置切。
  - 只存「字串的 id → 槽位」，不重複存文字；整句都是預設讀音的存空字串。
"""
from __future__ import annotations

import collections
import importlib.util
import json
import re
import sys
from pathlib import Path

import jieba

HERE = Path(__file__).resolve()
BACKEND = HERE.parents[1]
REPO = BACKEND.parent
sys.path.insert(0, str(BACKEND))

from app.services.interactive_spotlight import (  # noqa: E402
    DATA,
    interactive_spotlight,
    shown_texts,
    text_id,
)

_spec = importlib.util.spec_from_file_location("lesson_zhuyin_gen",
                                               HERE.parent / "generate_lesson_zhuyin.py")
gen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gen)

UI_TEXT = REPO / "frontend" / "src" / "components" / "interactive-spotlight" / "uiText.json"
SLOTS = json.loads((BACKEND / "data/zhuyin/font_slot_readings.json").read_text(encoding="utf-8"))["slots"]

_FONT = json.loads((BACKEND / "data/zhuyin/font_readings.json").read_text(encoding="utf-8"))
#: 人工看過、上面幾層會給錯的（留一份測試的錯誤清單逐類看過，2026-12-29）。括號裡那個字讀後面的音。
WORD_READINGS = [(re.compile(p), r) for p, r in (
    (r"(長)[高大]", "ㄓㄤˇ"), (r"學(長)", "ㄓㄤˇ"),
    (r"[萬劃](一)", "ㄧ"), (r"(?:實驗|研究|大題|例|情境|步驟|資料|表|圖)(一)(?![定直起樣個些次句段種])", "ㄧ"),
    (r"因(應)(?!該)", "ㄧㄥˋ"), (r"(應)[付邀援運變]", "ㄧㄥˋ"), (r"相(應)(?!該)", "ㄧㄥˋ"),
    (r"[一二兩三四五六幾多無此別各0-9](處)(?!理|分|罰|境|置|方|於|在)", "ㄔㄨˋ"), (r"[0-9] (處)", "ㄔㄨˋ"),
    (r"(處)理", "ㄔㄨˇ"), (r"(括)", "ㄎㄨㄛˋ"), (r"期(待)", "ㄉㄞˋ"), (r"時(間)", "ㄐㄧㄢ"),
    (r"(便)宜", "ㄆㄧㄢˊ"), (r"(重)要", "ㄓㄨㄥˋ"),
    (r"(重)新", "ㄔㄨㄥˊ"), (r"廳(長)", "ㄓㄤˇ"), (r"誠實(地)", "ㄉㄜ˙"), (r"答(應)", "ㄧㄥ"),
    (r"對(應)(?!該)", "ㄧㄥˋ"), (r"部(分)", "ㄈㄣˋ"), (r"青(少)年", "ㄕㄠˋ"), (r"覺(得)", "ㄉㄜ˙"),
    (r"睡(覺)", "ㄐㄧㄠˋ"), (r"(彈)性", "ㄊㄢˊ"), (r"(差)別", "ㄔㄚ"), (r"(量)身", "ㄌㄧㄤˊ"),
    (r"(鋪)陳", "ㄆㄨ"), (r"(相)信", "ㄒㄧㄤ"), (r"(得)分", "ㄉㄜˊ"),
    (r"(?<![少多])(數)(?:零錢|幾|蟋蟀|一數|一下|數)", "ㄕㄨˇ"), (r"數一(數)", "ㄕㄨˇ"), (r"數(一)數", "ㄧˋ"),
    (r"[變受忘免少得做到看吃睡動停離過出算用聽掉躲逃救跟]不(了)(?!解)", "ㄌㄧㄠˇ"),
    (r"(?<![成認行作以變])(為)了", "ㄨㄟˋ"), (r"為(了)(?!解(?![決開釋除答套]))", "ㄌㄜ˙"),
    (r"(句)(?!踐)", "ㄐㄩˋ"), (r"(為)人(?=打|類|們|服|帶)", "ㄨㄟˋ"),
)]

_MARK = re.compile(r"\*\*|__|==")
_SLOT = re.compile(r"\{\{[^}]*\}\}|\{[^{}]+\}")


def plain(raw: str) -> tuple[str, list[int]]:
    """原字串 → (拿掉標記的句子, 每個字在原字串的 UTF-16 位置；補上去的字是 -1)。"""
    chars: list[str] = []
    where: list[int] = []

    def add(text: str, start: int | None) -> None:
        pos = start
        for ch in text:
            chars.append(ch)
            where.append(-1 if pos is None else pos)
            if pos is not None:
                pos += 2 if ord(ch) > 0xFFFF else 1

    def u16(i: int) -> int:
        return len(raw[:i].encode("utf-16-le")) // 2

    def run(start: int, end: int) -> None:
        last = start
        for m in _MARK.finditer(raw, start, end):
            add(raw[last:m.start()], u16(last))
            last = m.end()
        add(raw[last:end], u16(last))

    last = 0
    for m in _SLOT.finditer(raw):
        run(last, m.start())
        if m.group().startswith("{{"):
            add("＿＿", None)             # 學生要填的，不能拿答案當上下文印出去
        else:
            add("（", None)
            pos = m.start() + 1
            for n, option in enumerate(m.group()[1:-1].split("|")):
                if n:
                    add("、", None)
                star = option.startswith("*")
                run(pos + star, pos + len(option))
                pos += len(option) + 1
            add("）", None)
        last = m.end()
    run(last, len(raw))
    return "".join(chars), where


def reading(ch: str, slot: str) -> str | None:
    return SLOTS[ch].get(slot)


def slot_for(ch: str, want: str) -> str | None:
    return next((s for s, r in SLOTS[ch].items() if r == want), None)


_NUMERIC = re.compile(r"[第十百千零〇二三四五六七八九初表圖例之其0-9０-９]")


def sandhi(text: str, i: int, ss: list[str]) -> str | None:
    """「一」「不」的變調：後面是四聲或輕聲讀 ㄧˊ／ㄅㄨˊ，其他讀 ㄧˋ／ㄅㄨˋ。

    序數、數字、句尾的「一」不變調，那些留給先例和選擇器。
    """
    ch, before, after = text[i], text[i - 1:i], text[i + 1:i + 2]
    after_reading = _FONT["single"].get(after) or (reading(after, ss[i + 1]) if after in SLOTS else None)
    if not after_reading or (ch == "一" and (_NUMERIC.match(before) or _NUMERIC.match(after))):
        return None
    falling = after_reading[-1] == "ˋ" or after == "個"
    if ch == "不":
        return "ㄅㄨˊ" if falling else "ㄅㄨˋ"
    return "ㄧˊ" if falling else "ㄧˋ"


class Precedent:
    """現有注音表裡，同樣的上下文讀什麼：前後各三個字 → 各兩個字 → 同一個詞 → 各一個字。

    只看單邊的上下文不收：「在教」「理由說」這種左邊相同、右邊不同詞的，讀音常常不一樣。
    """

    STEPS = ("3", "2", "word", "1")
    NEED = {"3": (1, .75), "2": (1, .8), "word": (2, .9), "1": (2, .95)}

    def __init__(self, skip: frozenset[str] = frozenset()) -> None:
        self.seen = {s: collections.defaultdict(collections.Counter) for s in self.STEPS}
        for path in sorted((BACKEND / "data/lessons").glob("L*/v*/zhuyin.json")):
            if path.parts[-3] in skip:
                continue
            for row in json.loads(path.read_text(encoding="utf-8"))["texts"]:
                if len(row["text"]) == row["n"]:          # 含非 BMP 字的少數句子不拿來當先例
                    self._learn(row["text"], row["ssz"])

    @staticmethod
    def keys(text: str) -> dict[int, dict[str, str]]:
        """每個破音字位置 → 各種上下文的查詢鍵。"""
        word_at: dict[int, tuple[str, int]] = {}
        pos = 0
        for w in jieba.cut(text, HMM=False):
            for k in range(len(w)):
                word_at[pos + k] = (w, k)
            pos += len(w)
        out = {}
        for i, ch in enumerate(text):
            if ch not in SLOTS:
                continue
            ks = {str(n): f"{text[max(0, i - n):i]}\0{ch}\0{text[i + 1:i + 1 + n]}" for n in (3, 2, 1)}
            word, at = word_at[i]
            # 「一」「不」在詞尾時，讀音看的是下一個詞
            if len(word) > 1 and not (ch in "一不" and at == len(word) - 1):
                ks["word"] = f"{word}\0{at}"
            out[i] = ks
        return out

    def _learn(self, text: str, ssz: str) -> None:
        for i, ks in self.keys(text).items():
            r = reading(text[i], "0000" if ssz[i] == "." else f"ss0{ssz[i]}")
            for step, key in ks.items():
                self.seen[step][key][r] += 1

    def ask(self, ks: dict[str, str]) -> tuple[str | None, str | None]:
        for step in self.STEPS:
            found = self.seen[step].get(ks[step]) if step in ks else None
            if not found:
                continue
            (best, n), total = found.most_common(1)[0], sum(found.values())
            least, share = self.NEED[step]
            if n >= least and n / total >= share:
                return best, step
        return None, None


def choose(text: str, ss: list[str], precedent: Precedent, log: list | None = None) -> list[str]:
    """選擇器給的槽位，逐字套上人工詞表、先例與變調規則。"""
    ss = list(ss)
    listed = {m.start(1): r for pattern, r in WORD_READINGS for m in pattern.finditer(text)}
    keys = precedent.keys(text)
    # 「一」「不」要看下一個字最後讀幾聲，所以排在最後
    for i in sorted(keys, key=lambda n: (text[n] in "一不", n)):
        ch = text[i]
        want, why = (listed[i], "list") if i in listed else precedent.ask(keys[i])
        if want is None and ch in "一不":
            want, why = sandhi(text, i, ss), "sandhi"
        slot = slot_for(ch, want) if want and want != reading(ch, ss[i]) else None
        if log is not None and (slot or want is None):
            log.append((text[max(0, i - 6):i], ch, text[i + 1:i + 7], reading(ch, ss[i]), want, why))
        if slot:
            ss[i] = slot
    return ss


def annotate(raws: list[str], bundle: Path, precedent: Precedent, log: list) -> dict[str, str]:
    plains = [plain(r) for r in raws]
    oracle = gen.run_oracle(bundle, [{"text": p} for p, _ in plains])
    out: dict[str, str] = {}
    for n, (raw, (text, where)) in enumerate(zip(raws, plains)):
        ss = oracle[str(n)]
        units = gen.u16_chars(text)
        if len(ss) != len(units):
            sys.exit(f"長度不符：{raw[:40]}")
        ss, _ = gen._adjudicate_he(text, ss)
        ss, _ = gen._adjudicate_xiang(text, ss)
        # 非 BMP 的字（🄐 這類題號）在 JS 佔兩格，用兩個佔位符代替，位置才對得上
        ss = choose("".join("□□" if ord(ch) > 0xFFFF else ch for ch in text), ss, precedent, log)
        full = ["0000"] * (len(raw.encode("utf-16-le")) // 2)
        pos = 0
        for ch, at in zip(text, where):
            for k in range(2 if ord(ch) > 0xFFFF else 1):
                if at >= 0:
                    full[at + k] = ss[pos]
                pos += 1
        ssz = gen._pack_slots(full)
        out[raw] = "" if not ssz.strip(".") else ssz
    return out


def main() -> int:
    uids = sys.argv[1:] or sorted(p.stem for p in DATA.glob("L*.json") if "." not in p.stem)
    bundle = gen.build_bundle()
    precedent = Precedent()
    texts = {uid: list(dict.fromkeys(shown_texts(interactive_spotlight(uid)))) for uid in uids}
    ui = sorted(set(json.loads(UI_TEXT.read_text(encoding="utf-8")).values())) if UI_TEXT.exists() else []
    log: list = []           # 改了哪些、哪些沒有先例可查；要複查讀音時印這個
    answers = annotate(list(dict.fromkeys([t for ts in texts.values() for t in ts] + ui)),
                       bundle, precedent, log)
    for uid, ts in texts.items():
        (DATA / f"{uid}.zhuyin.json").write_text(
            json.dumps({text_id(t): answers[t] for t in ts}, indent=0) + "\n", encoding="utf-8")
    (DATA / "_ui.zhuyin.json").write_text(
        json.dumps([{"text": t, "ssz": answers[t]} for t in ui], ensure_ascii=False, indent=1) + "\n",
        encoding="utf-8")
    print(f"✓ {len(uids)} 課 · {sum(map(len, texts.values()))} 句 · 改讀音 "
          f"{sum(r[4] is not None for r in log)} 處 · 沒有先例、照選擇器 {sum(r[4] is None for r in log)} 處")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
