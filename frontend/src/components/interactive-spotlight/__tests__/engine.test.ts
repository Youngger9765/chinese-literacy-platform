import { describe, expect, it } from 'vitest';
import { answerOf, check, initialAnswer, judge, parseSlots, submitFollowup, visibleParts } from '../engine';
import type { ItemState, LeafItem } from '../types';

const inline = (text: string): LeafItem => ({ type: 'inline', key: 'k', text });
const ok = (text: string, answer: string) => judge(inline(text), [answer]).ok;

describe('短填空', () => {
  it('全形半形、標點、台臺不計較，多寫幾個字也可以', () => {
    expect(ok('{{臺灣}}', '台灣')).toBe(true);
    expect(ok('{{30}}', '３０')).toBe(true);
    expect(ok('{{難過/傷心}}', '傷心。')).toBe(true);
    expect(ok('{{難過}}', '覺得很難過')).toBe(true);
  });

  it('多寫的字把意思反過來就不算對', () => {
    expect(ok('{{難過}}', '不難過')).toBe(false);
    expect(ok('{{難過}}', '沒有難過')).toBe(false);
    expect(ok('{{不公平}}', '不公平')).toBe(true);
    expect(ok('{{不公平}}', '很不公平')).toBe(true);
  });

  it('一個字的答案要完全一樣', () => {
    expect(ok('{{水}}', '水')).toBe(true);
    expect(ok('{{水}}', '冰水')).toBe(false);
  });

  it('關鍵詞題每一組都要有一個', () => {
    const text = '{{~下雨,雨天;帶傘}}';
    expect(ok(text, '因為雨天所以要帶傘')).toBe(true);
    expect(ok(text, '因為雨天')).toBe(false);
  });
});

it('格子的位置是原字串的位置（注音照這個位置切）', () => {
  const raw = '他{很**高**|*矮}，像{{樹}}';
  const parts = parseSlots(raw);
  expect(parts.map((p) => p.kind)).toEqual(['text', 'pick', 'text', 'fill']);
  const pick = parts[1] as Extract<(typeof parts)[number], { kind: 'pick' }>;
  expect(pick.options.map((o) => raw.slice(o.start, o.end))).toEqual(['很**高**', '矮']);
  expect(pick.answer).toEqual([1]);
});

describe('按檢查', () => {
  const item: LeafItem = { type: 'choice', key: 'q', options: ['甲', '乙', '丙'], answer: 1, hints: ['一', '二', '三'] };
  const answer = (state: ItemState, a: number) => check(item, { ...state, a: [a] }).state;

  it('還沒選就不算一次', () => {
    expect(check(item, {})).toEqual({ state: {}, need: 'needChoice' });
  });

  it('三層提示用完才做記號，做了記號還能自己想通', () => {
    let s = answer({}, 0);
    expect(s).toMatchObject({ lv: 1, first: [0] });
    s = answer(s, 2);
    s = answer(s, 0);
    expect(s.lv).toBe(3);
    expect(s.ask).toBeUndefined();
    s = answer(s, 0);
    expect(s).toMatchObject({ lv: 3, ask: true, first: [0] });
    s = answer(s, 1);
    expect(s).toMatchObject({ st: 'hinted', first: [0], chk: [1] });
    expect(s.ask).toBeUndefined();
  });

  it('開放題要把追問回答完才算完成', () => {
    const open: LeafItem = { type: 'open', key: 'o', followups: ['為什麼？', '然後呢？'] };
    let s = check(open, { a: '我覺得可以先問清楚' }).state;
    expect(s.st).toBeUndefined();
    expect(submitFollowup(open, { ...s, fd: ' ' }).need).toBe('needFollow');
    s = submitFollowup(open, { ...s, fd: '這樣比較好' }).state;
    expect(s.st).toBeUndefined();
    s = submitFollowup(open, { ...s, fd: '再想想' }).state;
    expect(s).toMatchObject({ st: 'solo', fu: ['這樣比較好', '再想想'] });
    expect(s.fd).toBeUndefined();
  });
});

it('排序題的起始順序固定，而且不會一開始就是對的', () => {
  const item: LeafItem = { type: 'order', key: 'abc', items: ['1', '2', '3', '4'] };
  expect(initialAnswer(item)).toEqual(initialAnswer(item));
  expect(judge(item, answerOf(item, undefined)).ok).toBe(false);
});

it('一步一步做的題組，上一步過了才看得到下一步', () => {
  const parts: LeafItem[] = ['a', 'b', 'c'].map((key) => ({ type: 'text', key }));
  expect(visibleParts(parts, true, {})).toBe(1);
  expect(visibleParts(parts, true, { a: { st: 'solo' } })).toBe(2);
  expect(visibleParts(parts, true, { a: { st: 'solo' }, b: { ask: true } })).toBe(3);
  expect(visibleParts(parts, false, {})).toBe(3);
});
