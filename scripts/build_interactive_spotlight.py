#!/usr/bin/env python3
"""「互動聚光燈」課次資料 → `backend/data/spotlight_interactive/<lesson_uid>.json`

來源是產品端編的互動聚光燈（每課一個 `KIST.lesson({...})` 資料檔，格式見那個資料夾裡的
「資料格式說明.md」）。來源改了內容之後重跑這支，就會更新主系統的資料：

    python3 scripts/build_interactive_spotlight.py --src <互動聚光燈資料夾>            # 寫入
    python3 scripts/build_interactive_spotlight.py --src <互動聚光燈資料夾> --check    # 只列差異
    python3 backend/scripts/generate_interactive_spotlight_zhuyin.py                   # 接著補注音

做四件事：
  1. 課次代號 → lesson_uid（`G4-L9`、`P-L4`＝體-L4、`C-L3`＝文-L3），並比對課文內容。
     代號對得上、課文對不上就中止 —— 放錯課的聚光燈，每一題都會是錯的。
  2. 每一題給一個由**題目內容**算出來的 `key`。學生的作答用它存；之後插題、刪題、改提示
     都不會讓別題的答案錯位，題目或答案本身改了則那一題重做。
  3. 去掉畫面用不到的欄位。
  4. 圖片縮小、轉 webp 放進 `frontend/public/spotlight-interactive/<uid>/`（要 --images）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Iterator

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

OUT = ROOT / "backend" / "data" / "spotlight_interactive"
IMAGES = ROOT / "frontend" / "public" / "spotlight-interactive"
LOADER = ROOT / "scripts" / "interactive_spotlight" / "load.cjs"

LESSON_KEYS = ("kind", "spotlight", "strategy", "intro", "sectionsInOrder", "passage",
               "sections", "takeaway", "selfCheck")
#: 改了這些不影響「學生答的是哪一題、對不對」，所以不進 key
NOT_IDENTITY = ("label", "hints", "optionHints", "explain", "closing", "perspectives", "layout",
                "placeholder", "frame", "image", "figure")

#: 一課有兩個聚光燈步驟、各對一篇課文的：第幾個大題屬於哪一篇（uid → 大題索引，照課文順序）
SECTIONS_PER_TEXT = {"L0111": [[0], [1]]}

#: 來源沒寫圖說的圖，螢幕報讀要有話可說（2026-12-29 逐張看過寫的）
ALT = {
    ("G5-L9", "image14.png"): "流程圖：遇到難詞先問知不知道字義；知道就拆詞釋義，不知道就用上下文推詞義，推不出來再查字典或問人",
    ("G5-L16", "table1.png"): "表1 兩種掃雷方式的比較：金屬探測器和非洲巨鼠的安全性、效能、成本、方便性",
    ("G5-L16", "table1_example.png"): "表1 的讀法示範：從「非洲巨鼠」那一欄和「效能」那一列，找到交會的那一格",
    ("G7-L22", "fig1.svg"): "圖1 1951到2024年臺灣婦女總生育率折線圖",
    ("G7-L22", "fig2.svg"): "圖2 2011到2023年臺灣出生人數與死亡人數折線圖",
    ("G9-L12", "image4.jpeg"): "圖一 巴斯德鵝頸瓶實驗的設計與程序，分成三組",
    ("G9-L13", "image5.png"): "圖一 近兩世紀地球暖化程度示意圖",
    ("G9-L13", "image6.png"): "圖二 溫室效應示意圖",
    ("G9-L13", "image7.png"): "圖三 二氧化碳排放量和氣溫升高息息相關，1880到2025年",
    ("G9-L13", "image8.png"): "圖四 地球近42萬年來的平均氣溫變化示意圖",
    ("G9-L14", "image5.png"): "兩隻八哥站在樹枝上，左邊是白尾八哥，右邊是臺灣冠八哥",
    ("G9-L14", "table1.png"): "表一 白尾八哥與臺灣冠八哥特徵異同比較表",
    ("G9-L14", "table2.png"): "表二 近年兩種臺灣常見八哥之族群與分布調查",
}

_NOISE = re.compile(r"[\W_]+")


def norm(text: Any) -> str:
    return _NOISE.sub("", str(text or "")).replace("台", "臺")


def grams(text: str, n: int = 4) -> set[str]:
    return {text[i:i + n] for i in range(len(text) - n + 1)}


def lesson_code(source_id: str) -> str:
    return source_id.replace("P-L", "體-L").replace("C-L", "文-L")


def load_source(src: Path) -> dict[str, dict]:
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "all.json"
        subprocess.run(["node", str(LOADER), str(src), str(out)], check=True)
        return json.loads(out.read_text(encoding="utf-8"))


def lesson_text(lesson: dict) -> str:
    body = lesson.get("paragraphs") or lesson.get("content") or []
    if isinstance(body, str):
        return norm(body)
    return norm("".join(p if isinstance(p, str) else str(p.get("text") or "") for p in body))


def match_lessons(source: dict[str, dict]) -> dict[str, dict]:
    """課次代號 → 主系統的課。代號與課文內容都要對上。"""
    from app.services.lesson_loader import get_all_lessons  # noqa: PLC0415

    by_code: dict[str, list[dict]] = {}
    for lesson in get_all_lessons():
        by_code.setdefault(str(lesson.get("lesson_code")), []).append(lesson)
    out: dict[str, dict] = {}
    for sid, data in source.items():
        found = by_code.get(lesson_code(sid)) or []
        if len(found) != 1:
            sys.exit(f"{sid}〈{data.get('title')}〉：主系統有 {len(found)} 課是這個代號")
        mine = grams(norm("".join(p for p in (data.get("passage") or {}).get("paras", [])
                                  if isinstance(p, str))))
        theirs = grams(lesson_text(found[0]))
        overlap = len(mine & theirs) / max(1, min(len(mine), len(theirs)))
        if overlap < 0.85:
            sys.exit(f"{sid}〈{data.get('title')}〉和 {found[0]['lesson_uid']}"
                     f"〈{found[0].get('title')}〉的課文只有 {overlap:.0%} 相同")
        out[sid] = found[0]
    return out


def leaves(items: list[dict]) -> Iterator[dict]:
    for item in items:
        if item["type"] == "group":
            yield from leaves(item["parts"])
        else:
            yield item


def add_keys(lesson: dict) -> None:
    seen: dict[str, int] = {}
    for section in lesson["sections"]:
        for item in leaves(section["items"]):
            identity = {k: v for k, v in item.items() if k not in NOT_IDENTITY}
            digest = hashlib.sha256(json.dumps(identity, ensure_ascii=False, sort_keys=True)
                                    .encode()).hexdigest()[:8]
            seen[digest] = seen.get(digest, 0) + 1
            item["key"] = digest if seen[digest] == 1 else f"{digest}-{seen[digest]}"


def image_specs(node: Any) -> Iterator[tuple[dict | list, Any, str]]:
    """每一個提到圖片的位置：(容器, 鍵, 檔名)。"""
    if isinstance(node, dict):
        for key in ("image", "img"):
            value = node.get(key)
            if isinstance(value, str):
                yield node, key, value
            elif isinstance(value, dict):
                yield value, "src", value["src"]
            elif isinstance(value, list):
                for i, v in enumerate(value):
                    yield (value, i, v) if isinstance(v, str) else (v, "src", v["src"])
        for value in node.values():
            yield from image_specs(value)
    elif isinstance(node, list):
        for value in node:
            yield from image_specs(value)


def build(source: dict[str, dict]) -> tuple[dict[str, dict], dict[str, dict[str, str]]]:
    docs: dict[str, dict] = {}
    images: dict[str, dict[str, str]] = {}
    for sid, lesson in match_lessons(source).items():
        uid = lesson["lesson_uid"]
        doc = {"lesson_uid": uid, "source_id": sid,
               **{k: source[sid][k] for k in LESSON_KEYS if source[sid].get(k) is not None}}
        add_keys(doc)
        for holder, key, name in list(image_specs(doc)):
            target = name if name.endswith(".svg") else f"{Path(name).stem}.webp"
            images.setdefault(uid, {})[name] = target
            alt = ALT.get((sid, name))
            if key == "src":
                holder["src"] = target
                if alt and not holder.get("caption"):
                    holder.setdefault("alt", alt)
            else:       # 只寫檔名的，補成物件才放得下 alt
                holder[key] = {"src": target, **({"alt": alt} if alt else {})}
        if uid in SECTIONS_PER_TEXT:
            slugs = [s["slug"] for s in lesson["manifest_sections"]
                     if s.get("module") == "full_text_annotate"]
            groups = SECTIONS_PER_TEXT[uid]
            if len(slugs) != len(groups):
                sys.exit(f"{uid}：課文 {len(slugs)} 篇，但設定分成 {len(groups)} 組")
            for slug, indexes in zip(slugs, groups):
                for i in indexes:
                    doc["sections"][i]["text_ref"] = slug
        docs[uid] = doc
    return docs, images


def dump(doc: dict) -> str:
    return json.dumps(doc, ensure_ascii=False, indent=1) + "\n"


def write_images(src: Path, source_ids: dict[str, str], images: dict[str, dict[str, str]]) -> None:
    from PIL import Image  # noqa: PLC0415

    for uid, names in images.items():
        folder = IMAGES / uid
        folder.mkdir(parents=True, exist_ok=True)
        for name, target in names.items():
            path = src / "lessons" / "img" / source_ids[uid] / name
            if name.endswith(".svg"):
                shutil.copyfile(path, folder / target)
                continue
            with Image.open(path) as im:
                im = im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")
                im.thumbnail((1400, 1400))
                im.save(folder / target, "WEBP", quality=86, method=6)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", type=Path, required=True, help="互動聚光燈資料夾（裡面有 lessons/data）")
    ap.add_argument("--check", action="store_true", help="只列出會變的課，不寫入")
    ap.add_argument("--images", action="store_true", help="同時轉圖片（要裝 Pillow）")
    args = ap.parse_args()

    source = load_source(args.src)
    docs, images = build(source)
    OUT.mkdir(parents=True, exist_ok=True)
    old = {p.stem: p.read_text(encoding="utf-8") for p in OUT.glob("L*.json") if "." not in p.stem}
    changed = [uid for uid, doc in docs.items() if old.get(uid) != dump(doc)]
    gone = sorted(set(old) - set(docs))
    print(f"來源 {len(docs)} 課；要更新 {len(changed)} 課；來源已經沒有 {len(gone)} 課"
          + (f"：{'、'.join(gone)}" if gone else ""))
    if args.check:
        return 1 if changed or gone else 0
    for uid in changed:
        (OUT / f"{uid}.json").write_text(dump(docs[uid]), encoding="utf-8")
    if args.images:
        write_images(args.src, {uid: d["source_id"] for uid, d in docs.items()}, images)
    if gone:
        print("沒有自動刪除來源已經沒有的課，確認後請手動移除。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
