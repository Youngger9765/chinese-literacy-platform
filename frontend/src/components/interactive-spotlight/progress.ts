/**
 * 互動聚光燈存進 `step_data.spotlight` 的內容。
 *
 * 成績單與老師端讀的是 `feedback`／`answerLog`／`allDone`（跟舊版聚光燈同一組欄位），
 * 畫面自己要還原的是 `items`。
 */
import {
  allLeaves,
  allSettled,
  answerOf,
  cellOf,
  countStates,
  editableBars,
  isGraded,
  parseSlots,
  type Counts,
  type SlotPart,
} from './engine';
import type { Answer, InteractiveSpotlight, ItemStates, LeafItem, SlotAnswer, SpotlightItem } from './types';

export const RENDERER = 'spotlight_interactive';

export interface SpotlightProgress extends Record<string, unknown> {
  renderer: typeof RENDERER;
  items: ItemStates;
  selfCheck: number[];
  counts: Counts;
  feedback: Record<string, boolean>;
  answerLog: Record<
    string,
    { order: number; label: string; firstAnswer: string; latestAnswer: string; correctAnswer: null }
  >;
  allDone: boolean;
}

/** 拿掉標記，換成一行純文字 */
export const plainText = (raw: string | undefined): string =>
  (raw ?? '').replace(/\*\*|__|==/g, '').replace(/\s*\n\s*/g, ' ').trim();

const slotText = (raw: string, parts: SlotPart[], fill: (p: Exclude<SlotPart, { kind: 'text' }>) => string) =>
  parts.map((p) => (p.kind === 'text' ? raw.slice(p.start, p.end) : fill(p))).join('');

function sentence(item: LeafItem): string {
  if (item.type === 'inline') return plainText(slotText(item.text, parseSlots(item.text), () => '＿＿'));
  if (item.type === 'mark') return plainText(item.text);
  if (item.type === 'table') return plainText(item.caption);
  return '';
}

const clip = (s: string) => (s.length > 120 ? `${s.slice(0, 118)}……` : s);

export interface TitledItem {
  item: LeafItem;
  section: string;
  title: string;
}

/** 每一題配一個老師看得懂的題目：題組的題幹接上小題自己的題幹 */
export function titledItems(doc: InteractiveSpotlight): TitledItem[] {
  const out: TitledItem[] = [];
  doc.sections.forEach((s) => {
    const section = plainText(s.title);
    const walk = (items: SpotlightItem[], above: string) =>
      items.forEach((it) => {
        const own = plainText(it.prompt);
        if (it.type === 'group') walk(it.parts, [above, own].filter(Boolean).join('　'));
        else {
          const parts = [above, own || sentence(it)].filter(Boolean);
          out.push({ item: it, section, title: clip(parts.join('　') || section) });
        }
      });
    walk(s.items, '');
  });
  return out;
}

/** 把作答寫成老師讀得懂的一句話 */
export function answerText(item: LeafItem, answer: Answer | undefined): string {
  if (answer === undefined) return '';
  const pick = (raw: string, p: SlotPart, v: SlotAnswer | undefined): string => {
    if (Array.isArray(v)) {
      return p.kind === 'pick' ? v.map((i) => p.options[i]).filter(Boolean).map((o) => plainText(raw.slice(o.start, o.end))).join('、') || '＿' : '＿';
    }
    return v?.trim() || '＿';
  };
  switch (item.type) {
    case 'choice':
      return (answer as number[]).map((i) => plainText(item.options[i])).join('、');
    case 'mark': {
      let pos = 0;
      const words = item.tokens.map(([n]) => item.text.slice(pos, (pos += n)));
      return (answer as number[]).map((i) => plainText(words[i])).join('、');
    }
    case 'inline': {
      const values = answer as SlotAnswer[];
      return plainText(slotText(item.text, parseSlots(item.text), (p) => `【${pick(item.text, p, values[p.slot])}】`));
    }
    case 'table': {
      const values = answer as SlotAnswer[];
      let next = 0;
      return item.rows
        .flatMap((row) =>
          row.flatMap((cell) => {
            const raw = cellOf(cell).t;
            const slots = parseSlots(raw, next).filter((p) => p.kind !== 'text');
            next += slots.length;
            return slots.map((p) => pick(raw, p, 'slot' in p ? values[p.slot] : undefined));
          }),
        )
        .join('；');
    }
    case 'order':
      return (answer as number[]).map((i) => plainText(item.items[i])).join(' → ');
    case 'sort':
      return item.items
        .map((it, i) => `${plainText(it.t)}：${plainText(item.categories[(answer as number[])[i]]) || '＿'}`)
        .join('；');
    case 'chart': {
      const names = item.chart.kind === 'pie' ? [item.chart.label ?? ''] : editableBars(item.chart).map((i) => item.chart.bars![i].label);
      return (answer as number[]).map((v, i) => `${names[i]} ${v}%`.trim()).join('、');
    }
    default:
      return String(answer);
  }
}

export function buildProgress(doc: InteractiveSpotlight, items: ItemStates, selfCheck: number[]): SpotlightProgress {
  const feedback: SpotlightProgress['feedback'] = {};
  const answerLog: SpotlightProgress['answerLog'] = {};
  titledItems(doc).forEach(({ item, title }, order) => {
    const s = items[item.key];
    if (!s || s.chk === undefined || !isGraded(item)) return;
    feedback[item.key] = !!s.st;
    answerLog[item.key] = {
      order,
      label: title,
      firstAnswer: answerText(item, s.first),
      latestAnswer: answerText(item, s.st ? answerOf(item, s) : s.chk),
      // ⛔ 不附標準答案：這套聚光燈的原則是答錯不給答案，成績單也一樣
      correctAnswer: null,
    };
  });
  return {
    renderer: RENDERER,
    items,
    selfCheck,
    counts: countStates(doc, items),
    feedback,
    answerLog,
    allDone: allSettled(doc, items),
  };
}

/** 從存檔還原。題目改過的那幾題 key 會不一樣，自然從頭做；其他題照舊。 */
export function restore(doc: InteractiveSpotlight, saved: Record<string, unknown> | undefined): { items: ItemStates; selfCheck: number[] } {
  if (saved?.renderer !== RENDERER) return { items: {}, selfCheck: [] };
  const known = new Set(allLeaves(doc).map((it) => it.key));
  const items = (saved.items ?? {}) as ItemStates;
  return {
    items: Object.fromEntries(Object.entries(items).filter(([k, v]) => known.has(k) && v && typeof v === 'object')),
    selfCheck: Array.isArray(saved.selfCheck) ? (saved.selfCheck as number[]) : [],
  };
}
