/** 測試共用：讀真的 168 課資料、替每一題算出正確與錯誤的作答 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chartTargets, initialAnswer, parseSlots, tableParts, type SlotPart } from '../engine';
import type { Answer, InteractiveSpotlight, LeafItem, SlotAnswer } from '../types';

const DATA = resolve(process.cwd(), '../backend/data/spotlight_interactive');
const read = (name: string) => JSON.parse(readFileSync(resolve(DATA, name), 'utf8'));

export const lessons: InteractiveSpotlight[] = readdirSync(DATA)
  .filter((f) => /^L\d+\.json$/.test(f))
  .sort()
  .map(read);

export const lesson = (uid: string) => lessons.find((l) => l.lesson_uid === uid)!;

const id = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);

/** 這一課（和介面用語）有注音的字串 → 槽位 */
export function zhuyinTable(uid: string): (text: string) => string | undefined {
  const slots = read(`${uid}.zhuyin.json`) as Record<string, string>;
  const ui = new Map((read('_ui.zhuyin.json') as { text: string; ssz: string }[]).map((r) => [r.text, r.ssz]));
  return (text) => {
    const ssz = ui.get(text) ?? slots[id(text)];
    return ssz === '' ? '.'.repeat(text.length) : ssz;
  };
}

export const slotsOf = (item: LeafItem): Exclude<SlotPart, { kind: 'text' }>[] => {
  const parts = item.type === 'inline' ? parseSlots(item.text) : item.type === 'table' ? tableParts(item).flat(2) : [];
  return parts.filter((p): p is Exclude<SlotPart, { kind: 'text' }> => p.kind !== 'text');
};

const long = '我覺得應該先想清楚，再決定要怎麼做。';

export function rightAnswer(item: LeafItem): Answer {
  switch (item.type) {
    case 'choice':
      return item.answer === undefined ? [0] : [item.answer].flat();
    case 'mark':
      return item.tokens.flatMap(([, kind], i) => (kind === 2 ? [i] : []));
    case 'inline':
    case 'table':
      return slotsOf(item).map((s): SlotAnswer =>
        s.kind === 'pick' ? s.answer : s.kind === 'fill' ? s.accept[0] : s.accept.map((g) => g[0]).join('，'),
      );
    case 'text': {
      const words = (item.accept ?? []).map((g) => [g].flat()[0]).join('，') || long;
      return words.padEnd((item.minChars ?? 2) + 4, '了');
    }
    case 'open':
      return long.repeat(3);
    case 'order':
      return item.items.map((_, i) => i);
    case 'sort':
      return item.items.map((it) => it.c);
    case 'chart':
      return chartTargets(item.chart);
  }
}

/** 一個有作答、但不對的答案；沒有標準答案的題目回 null */
export function wrongAnswer(item: LeafItem): Answer | null {
  switch (item.type) {
    case 'choice': {
      if (item.answer === undefined) return null;
      const right = [item.answer].flat();
      const other = item.options.findIndex((_, i) => !right.includes(i));
      return other >= 0 ? [other] : right.slice(1); // 每個選項都對的複選題：漏選一個
    }
    case 'mark': {
      const extra = item.tokens.findIndex(([, kind]) => kind === 1);
      return extra >= 0 ? [extra] : [item.tokens.findIndex(([, kind]) => kind === 2)];
    }
    case 'inline':
    case 'table':
      return slotsOf(item).map((s): SlotAnswer =>
        s.kind === 'pick' ? [s.options.findIndex((_, i) => !s.answer.includes(i))] : '錯錯錯',
      );
    case 'text':
      return '錯'.repeat((item.minChars ?? 2) + 1);
    case 'open':
      return null;
    case 'order':
      return initialAnswer(item);
    case 'sort':
      return item.items.map((it) => (it.c + 1) % item.categories.length);
    case 'chart':
      return chartTargets(item.chart).map((v) => (v > 50 ? v - 25 : v + 25));
  }
}
