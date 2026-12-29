/**
 * 互動聚光燈的規則：怎麼算對、回什麼話、什麼時候出現下一題。純函式，不碰畫面。
 *
 * 規則照產品端原本的引擎，三條最重要的：
 *   1. **答錯不給答案。** 依序給最多三層提示；提示用完就做 🙋 記號請學生去問老師，
 *      而且放行到下一題 —— 沒有人會卡死在一題上。
 *   2. 一次就對是「自己完成」，看過提示才對是「看提示完成」。
 *   3. 開放題不判對錯，用追問引導學生說得更完整。
 */
import type {
  Answer,
  ChartSpec,
  Hint,
  InteractiveSpotlight,
  ItemState,
  ItemStates,
  LeafItem,
  SlotAnswer,
  SpotlightItem,
  TableCell,
  TableItem,
} from './types';
import uiText from './uiText.json';

export type UiKey = keyof typeof uiText;
/** 一句回饋：介面上固定的話（可以帶數字），或課次資料裡寫好的話 */
export type Note = { ui: UiKey; values?: Record<string, string | number> } | { text: string };

// ── 比對 ────────────────────────────────────────────────────────────────

const PUNCT = /[\s，。、！？：；「」『』（）()《》〈〉…—\-－,.!?:;"'“”‘’・·／/［］[\]【】~～]/g;

export function norm(s: unknown): string {
  return String(s ?? '')
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/台/g, '臺')
    .replace(PUNCT, '')
    .toLowerCase();
}

/** 每一組關鍵詞至少要出現一個。回傳還缺幾組。 */
export function missingKeywords(input: string, accept: (string | string[])[]): number {
  const t = norm(input);
  if (!t) return accept.length;
  return accept.filter((group) => {
    const alts = Array.isArray(group) ? group : [group];
    return !alts.some((alt) => t.includes(norm(alt)));
  }).length;
}

const NEGATION = /[不沒非無未別]/;

/** 短填空：寫的字包含答案、最多多四個字也算對 —— 但多出來的字不能把意思反過來。 */
function shortFillOk(input: string, accept: string[]): boolean {
  const t = norm(input);
  if (!t) return false;
  return accept.some((a) => {
    const n = norm(a);
    if (t === n) return true;
    if (n.length < 2 || !t.includes(n) || t.length > n.length + 4) return false;
    return !NEGATION.test(t.replace(n, ''));
  });
}

// ── 句子裡的格子：{甲|*乙}、{{答案/同義}}、{{~關鍵詞,同義;關鍵詞2}} ─────────────

export type SlotPart =
  | { kind: 'text'; start: number; end: number }
  | { kind: 'pick'; slot: number; options: { start: number; end: number }[]; answer: number[] }
  | { kind: 'fill'; slot: number; accept: string[]; width: number }
  | { kind: 'fill-long'; slot: number; accept: string[][] };

type Slot = Exclude<SlotPart, { kind: 'text' }>;

/** 位置都是原字串的位置：注音用原字串查表，畫面照位置切。 */
export function parseSlots(raw: string, firstSlot = 0): SlotPart[] {
  const parts: SlotPart[] = [];
  let slot = firstSlot;
  let last = 0;
  for (const m of raw.matchAll(/\{\{([^}]*)\}\}|\{([^{}]+)\}/g)) {
    const at = m.index;
    if (at > last) parts.push({ kind: 'text', start: last, end: at });
    if (m[1] !== undefined) {
      if (m[1].startsWith('~')) {
        parts.push({ kind: 'fill-long', slot, accept: m[1].slice(1).split(';').map((g) => g.split(',')) });
      } else {
        const accept = m[1].split('/');
        parts.push({ kind: 'fill', slot, accept, width: Math.max(...accept.map((a) => a.length)) });
      }
    } else {
      const options: { start: number; end: number }[] = [];
      const answer: number[] = [];
      let pos = at + 1;
      m[2].split('|').forEach((option, i) => {
        const star = option.startsWith('*');
        if (star) answer.push(i);
        options.push({ start: pos + (star ? 1 : 0), end: pos + option.length });
        pos += option.length + 1;
      });
      parts.push({ kind: 'pick', slot, options, answer });
    }
    slot += 1;
    last = at + m[0].length;
  }
  if (last < raw.length) parts.push({ kind: 'text', start: last, end: raw.length });
  return parts;
}

export const cellOf = (cell: string | TableCell): TableCell => (typeof cell === 'object' && cell ? cell : { t: String(cell ?? '') });

/** 表格每一格切好，格子編號由左到右、由上到下連續 */
export function tableParts(item: TableItem): SlotPart[][][] {
  let next = 0;
  return item.rows.map((row) =>
    row.map((cell) => {
      const parts = parseSlots(cellOf(cell).t, next);
      next += parts.filter((p) => p.kind !== 'text').length;
      return parts;
    }),
  );
}

const slotsIn = (parts: SlotPart[]): Slot[] => parts.filter((p): p is Slot => p.kind !== 'text');

function slotsOf(item: LeafItem): Slot[] {
  if (item.type === 'inline') return slotsIn(parseSlots(item.text));
  if (item.type === 'table') return slotsIn(tableParts(item).flat(2));
  return [];
}

const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));

const slotEmpty = (v: SlotAnswer | undefined) => (Array.isArray(v) ? !v.length : !norm(v));

function slotOk(slot: Slot, v: SlotAnswer | undefined): boolean {
  if (slot.kind === 'pick') return Array.isArray(v) && sameSet(slot.answer, v);
  if (typeof v !== 'string') return false;
  return slot.kind === 'fill' ? shortFillOk(v, slot.accept) : !!norm(v) && missingKeywords(v, slot.accept) === 0;
}

// ── 初始答案 ──────────────────────────────────────────────────────────────

/** 排序題的起始順序：由題目算出來，每台裝置、每次重整都一樣，而且不會一開始就是對的。 */
function shuffled(n: number, seed: string): number[] {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const out = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return n > 1 && out.every((v, i) => v === i) ? out.reverse() : out;
}

export const editableBars = (spec: ChartSpec): number[] =>
  (spec.bars ?? []).flatMap((b, i) => (b.edit ? [i] : []));

export function initialAnswer(item: LeafItem): Answer {
  switch (item.type) {
    case 'choice':
    case 'mark':
      return [];
    case 'inline':
    case 'table':
      return slotsOf(item).map((s) => (s.kind === 'pick' ? [] : ''));
    case 'order':
      return shuffled(item.items.length, item.key);
    case 'sort':
      return item.items.map(() => -1);
    case 'chart':
      return item.chart.kind === 'pie'
        ? [item.chart.start ?? 0]
        : editableBars(item.chart).map((i) => item.chart.bars![i].start ?? 0);
    default:
      return '';
  }
}

export const answerOf = (item: LeafItem, state: ItemState | undefined): Answer => state?.a ?? initialAnswer(item);

// ── 判斷一題 ──────────────────────────────────────────────────────────────

/** 有沒有標準答案。沒有的題目不算對錯、不進成績單。 */
export const isGraded = (item: LeafItem): boolean =>
  item.type !== 'open' && !(item.type === 'choice' && item.answer === undefined);

export const isMulti = (item: LeafItem): boolean =>
  item.type === 'choice' && (Array.isArray(item.answer) || (item.answer === undefined && !!item.multi));

interface Verdict {
  /** 還不能判斷，請學生先做這件事 */
  need?: UiKey;
  ok: boolean;
  /** 這次作答的具體回饋；⛔ 不可以說出答案 */
  notes: Note[];
  /** 句中格子、卡片：哪幾個不對 */
  bad?: boolean[];
}

const MARK_WORDS = {
  circle: ['circledWrong', 'circledMissing'],
  underline: ['underlinedWrong', 'underlinedMissing'],
  strike: ['struckWrong', 'struckMissing'],
} as const;

export const chartTargets = (spec: ChartSpec): number[] =>
  spec.kind === 'pie' ? [spec.target ?? 0] : editableBars(spec).map((i) => spec.bars![i].value);

/** 說出學生現在畫到哪裡，不說應該畫到哪裡 */
function chartNote(spec: ChartSpec, k: number, v: number): Note {
  if (spec.kind === 'pie') {
    const per = 100 / (spec.slices ?? 10);
    const full = Math.floor(v / per);
    const rest = (v - full * per) / per;
    return { ui: rest > 0.85 ? 'pieAlmost' : rest > 0.15 ? 'pieMore' : 'pieExact', values: { full, per } };
  }
  const step = spec.step ?? 10;
  const lo = Math.floor(v / step) * step;
  const name = spec.bars![editableBars(spec)[k]].label;
  return { ui: v % step === 0 ? 'barOnLine' : 'barBetween', values: { name, lo, hi: lo + step } };
}

export function judge(item: LeafItem, answer: Answer): Verdict {
  const wrong = (notes: Note[], bad?: boolean[]): Verdict => ({ ok: false, notes, bad });
  const right: Verdict = { ok: true, notes: [] };
  const need = (ui: UiKey): Verdict => ({ need: ui, ok: false, notes: [] });

  switch (item.type) {
    case 'choice': {
      const chosen = answer as number[];
      if (!chosen.length) return need('needChoice');
      if (item.answer === undefined) return right;
      const hint = (i: number): Note[] => (item.optionHints?.[i] ? [{ text: item.optionHints[i] }] : []);
      if (!Array.isArray(item.answer)) return chosen[0] === item.answer ? right : wrong(hint(chosen[0]));
      const correct = item.answer;
      if (sameSet(correct, chosen)) return right;
      const extra = chosen.filter((c) => !correct.includes(c));
      return wrong([
        extra.length ? { ui: 'pickedWrong', values: { n: extra.length } } : { ui: 'pickedMissing' },
        ...extra.flatMap(hint),
      ]);
    }
    case 'mark': {
      const picked = answer as number[];
      if (!picked.length) return need('needMark');
      const targets = item.tokens.flatMap(([, kind], i) => (kind === 2 ? [i] : []));
      const hit = picked.filter((i) => targets.includes(i)).length;
      const [extraKey, missKey] = MARK_WORDS[item.style ?? 'circle'];
      const notes: Note[] = [];
      if (picked.length > hit) notes.push({ ui: extraKey, values: { n: picked.length - hit } });
      if (targets.length > hit) notes.push({ ui: missKey, values: { n: targets.length - hit } });
      return notes.length ? wrong(notes) : right;
    }
    case 'inline':
    case 'table': {
      const slots = slotsOf(item);
      const values = answer as SlotAnswer[];
      const empty = slots.filter((_, i) => slotEmpty(values[i])).length;
      if (empty === slots.length) return need('needSlots');
      const bad = slots.map((s, i) => !slotOk(s, values[i]));
      const n = bad.filter(Boolean).length;
      if (!n) return right;
      return wrong(
        [
          ...(slots.length > 1 ? [{ ui: 'slotsWrong', values: { n } } as Note] : []),
          ...(empty ? [{ ui: 'slotsEmpty' } as Note] : []),
        ],
        bad,
      );
    }
    case 'text': {
      const v = answer as string;
      const len = norm(v).length;
      if (len < (item.minChars ?? 2)) return need(len ? 'moreText' : 'needText');
      const myth = item.reject?.find((r) => missingKeywords(v, [r.any]) === 0);
      if (myth) return wrong([{ text: myth.hint }]);
      const accept = item.accept ?? [];
      const missing = missingKeywords(v, accept);
      if (!missing) return right;
      return wrong(accept.length > 1 && missing < accept.length ? [{ ui: 'textPartly', values: { n: missing } }] : []);
    }
    case 'open': {
      const len = norm(answer).length;
      return len < (item.minChars ?? 6) ? need(len ? 'moreOpen' : 'needOpen') : right;
    }
    case 'order': {
      const n = (answer as number[]).filter((v, i) => v !== i).length;
      return n ? wrong([{ ui: 'orderWrong', values: { n } }]) : right;
    }
    case 'sort': {
      const picks = answer as number[];
      if (picks.every((p) => p === -1)) return need('needSort');
      const bad = item.items.map((it, i) => picks[i] !== it.c);
      const n = bad.filter(Boolean).length;
      return n ? wrong([{ ui: 'sortWrong', values: { n } }], bad) : right;
    }
    case 'chart': {
      const mine = answer as number[];
      if (mine.every((v) => v === 0)) return need('needChart');
      const targets = chartTargets(item.chart);
      const off = mine.map((v, k) => Math.abs(v - targets[k]) > (item.tolerance ?? 2));
      return off.some(Boolean)
        ? wrong(mine.flatMap((v, k) => (off[k] ? [chartNote(item.chart, k, v)] : [])))
        : right;
    }
  }
}

// ── 按下「檢查」之後 ───────────────────────────────────────────────────────

export const hintsOf = (item: LeafItem): Hint[] => (item.hints?.length ? item.hints : [uiText.defaultHint]);

const followupsOf = (item: LeafItem): string[] =>
  item.type === 'open' || item.type === 'choice' ? item.followups ?? [] : [];

/** 開放題：寫完了、正在回答第幾個追問；不是開放題或還沒寫完回 null */
export function openFollowup(item: LeafItem, state: ItemState | undefined): number | null {
  if (isGraded(item) || state?.chk === undefined || state.st) return null;
  return state.fu?.length ?? 0;
}

export const isSettled = (state: ItemState | undefined): boolean => !!state?.st || !!state?.ask;

export function check(item: LeafItem, state: ItemState): { state: ItemState; need?: UiKey } {
  const answer = answerOf(item, state);
  const verdict = judge(item, answer);
  if (verdict.need) return { state, need: verdict.need };
  const next: ItemState = { ...state, a: answer, chk: answer, first: state.first ?? answer };
  if (!isGraded(item)) return { state: followupsOf(item).length ? next : { ...next, st: 'solo' } };
  if (verdict.ok) {
    // 做了 🙋 記號之後自己想通的，記號就拿掉 —— 老師要找的是還卡著的題目
    if (item.type === 'chart') next.a = chartTargets(item.chart);
    return { state: { ...next, st: state.lv ? 'hinted' : 'solo', ask: undefined } };
  }
  const lv = state.lv ?? 0;
  return { state: lv < hintsOf(item).length ? { ...next, lv: lv + 1 } : { ...next, ask: true } };
}

export function submitFollowup(item: LeafItem, state: ItemState): { state: ItemState; need?: UiKey } {
  if (norm(state.fd).length < 2) return { state, need: 'needFollow' };
  const fu = [...(state.fu ?? []), state.fd!.trim()];
  const done = fu.length >= followupsOf(item).length;
  return { state: { ...state, fu, fd: undefined, ...(done ? { st: 'solo' as const } : {}) } };
}

// ── 整課 ─────────────────────────────────────────────────────────────────

export function leavesOf(items: SpotlightItem[]): LeafItem[] {
  return items.flatMap((it) => (it.type === 'group' ? leavesOf(it.parts) : [it]));
}

export const allLeaves = (doc: InteractiveSpotlight): LeafItem[] => doc.sections.flatMap((s) => leavesOf(s.items));

const settledAll = (items: SpotlightItem[], states: ItemStates) => leavesOf(items).every((it) => isSettled(states[it.key]));

/** 這一大題出現了沒（前面的題目都完成或做了記號才出現） */
export function sectionOpen(doc: InteractiveSpotlight, index: number, states: ItemStates): boolean {
  if (!index || !(doc.sections[index].lockUntilPrev || doc.sectionsInOrder)) return true;
  return doc.sections.slice(0, index).every((s) => settledAll(s.items, states));
}

/** 題組裡現在看得到前幾步 */
export function visibleParts(parts: SpotlightItem[], sequential: boolean | undefined, states: ItemStates): number {
  if (!sequential) return parts.length;
  const stuck = parts.findIndex((p) => !settledAll([p], states));
  return stuck === -1 ? parts.length : stuck + 1;
}

export interface Counts {
  total: number;
  solo: number;
  hinted: number;
  ask: number;
}

export function countStates(doc: InteractiveSpotlight, states: ItemStates): Counts {
  const leaves = allLeaves(doc);
  const n = (test: (s: ItemState | undefined) => boolean) => leaves.filter((it) => test(states[it.key])).length;
  return {
    total: leaves.length,
    solo: n((s) => s?.st === 'solo'),
    hinted: n((s) => s?.st === 'hinted'),
    ask: n((s) => !!s?.ask && !s.st),
  };
}

export const allSettled = (doc: InteractiveSpotlight, states: ItemStates): boolean =>
  allLeaves(doc).every((it) => isSettled(states[it.key]));
