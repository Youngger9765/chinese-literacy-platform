#!/usr/bin/env node
/**
 * 讀「互動聚光燈」的課次資料檔（每課一個 `KIST.lesson({...})`）→ 一份 JSON。
 *
 * 由 `scripts/build_interactive_spotlight.py` 呼叫。用 node 是因為來源就是 JS；
 * 放進 vm 沙盒、不給 require / process，資料檔只能交出資料，不能做別的事。
 *
 * 圈選題（mark）在這裡就切好詞：`Intl.Segmenter` 的切法每個瀏覽器版本不同，留到學生的
 * 裝置上才切，同一題在兩台平板會變成不同的格子，存下來的答案也會對不起來。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error('用法：load.cjs <互動聚光燈資料夾> <輸出.json>');
  process.exit(2);
}

const PUNCT = /[\s，。、！？：；「」『』（）()《》〈〉…—\-－,.!?:;"'“”‘’・·／/［］[\]【】~～]/g;
const isPunct = (s) => !s.replace(PUNCT, '');
const segmenter = new Intl.Segmenter('zh-Hant', { granularity: 'word' });

/** 規則同原本的引擎：`[目標]`、`|` 自己切，或照 unit 切。0=不能點 1=可以點 2=要找的 */
function tokenize(text, unit) {
  const explicit = text.includes('|');
  const pieces = [];
  let last = 0;
  for (const m of text.matchAll(/\[([^\]]+)\]/g)) {
    if (m.index > last) pieces.push([text.slice(last, m.index), false]);
    pieces.push([m[1], true]);
    last = m.index + m[0].length;
  }
  if (last < text.length) pieces.push([text.slice(last), false]);

  const tokens = [];
  for (const [t, target] of pieces) {
    if (target) {
      tokens.push([t, 2]);
      continue;
    }
    let parts;
    if (explicit) parts = t.split('|');
    else if (unit === 'char') parts = Array.from(t);
    else if (unit === 'clause') parts = t.match(/[^，、；。！？：]+[，、；。！？：]*|[，、；。！？：]+/g) || [t];
    else if (unit === 'sentence') parts = t.match(/[^。！？；]+[。！？；」]*|[。！？；」]+/g) || [t];
    else parts = Array.from(segmenter.segment(t), (s) => s.segment);
    for (const p of parts) if (p) tokens.push([p, isPunct(p) ? 0 : 1]);
  }
  return tokens;
}

function convertItem(item) {
  if (item.type === 'group') return { ...item, parts: (item.parts || []).map(convertItem) };
  if (item.type !== 'mark') return item;
  const tokens = tokenize(item.text, item.unit);
  return {
    ...item,
    text: tokens.map(([t]) => t).join(''),
    tokens: tokens.map(([t, kind]) => [t.length, kind]),
  };
}

const dir = path.join(src, 'lessons', 'data');
const lessons = {};
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
  let got = null;
  const KIST = { lesson: (l) => { got = l; } };
  const ctx = vm.createContext({ window: { KIST }, KIST }, { codeGeneration: { strings: false, wasm: false } });
  vm.runInContext(fs.readFileSync(path.join(dir, file), 'utf8'), ctx, { timeout: 2000, filename: file });
  if (!got || got.id !== path.basename(file, '.js')) {
    console.error(`${file}：沒有呼叫 KIST.lesson，或 id 和檔名不同`);
    process.exit(1);
  }
  const lesson = JSON.parse(JSON.stringify(got));
  for (const sec of lesson.sections || []) sec.items = (sec.items || []).map(convertItem);
  lessons[lesson.id] = lesson;
}
fs.writeFileSync(out, JSON.stringify(lessons));
