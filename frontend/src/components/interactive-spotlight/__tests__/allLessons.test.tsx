/**
 * 168 課、每一題都走一遍：做得完、做錯不會卡死、錯的時候不會把答案說出來、
 * 重新整理回得來、畫面上每一句中文都查得到注音。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PassageDrawer } from '../blocks';
import {
  allLeaves,
  allSettled,
  check,
  hintsOf,
  isGraded,
  isSettled,
  judge,
  sectionOpen,
  submitFollowup,
} from '../engine';
import InteractiveSpotlight from '../InteractiveSpotlight';
import { answerText, buildProgress, restore, titledItems } from '../progress';
import { SpotlightTextProvider } from '../text';
import type { ItemState, ItemStates, LeafItem } from '../types';
import { lesson, lessons, rightAnswer, wrongAnswer, zhuyinTable } from './lessons';

let lookup: (text: string) => string | undefined = () => undefined;
const missing: string[] = [];
let drawn = 0;
vi.mock('../../../context/ZhuyinContext', () => ({
  useZhuyin: () => ({
    processLinesSelective: ([raw]: string[]) => {
      drawn += 1;
      if (/[\u3400-\u9fff]/.test(raw) && lookup(raw)?.length !== raw.length) missing.push(raw);
      return [raw];
    },
  }),
}));

function solve(item: LeafItem, from: ItemState = {}): ItemState {
  let { state } = check(item, { ...from, a: rightAnswer(item) });
  for (let i = 0; i < 10 && !state.st; i++) {
    const result = submitFollowup(item, { ...state, fd: '因為我這樣想' });
    if (result.need || result.state === state) break;
    state = result.state;
  }
  return state;
}

/** 一直答錯，直到放行 */
function fail(item: LeafItem): ItemState {
  const a = wrongAnswer(item);
  if (a === null) return solve(item);
  let state: ItemState = {};
  for (let i = 0; i <= hintsOf(item).length; i++) state = check(item, { ...state, a }).state;
  return state;
}

const every = (doc: (typeof lessons)[number], how: (item: LeafItem) => ItemState): ItemStates =>
  Object.fromEntries(allLeaves(doc).map((it) => [it.key, how(it)]));

const label = (doc: (typeof lessons)[number], item: LeafItem) => `${doc.lesson_uid} ${item.type} ${item.key}`;

describe('168 課的內容', () => {
  it('每一課都有題目，題目的代號不重複', () => {
    expect(lessons).toHaveLength(168);
    lessons.forEach((doc) => {
      const keys = allLeaves(doc).map((it) => it.key);
      expect(keys.length, doc.lesson_uid).toBeGreaterThan(0);
      expect(new Set(keys).size, doc.lesson_uid).toBe(keys.length);
    });
  });

  it('照正確答案作答，每一題都一次就過', () => {
    const stuck = lessons.flatMap((doc) =>
      allLeaves(doc).filter((it) => solve(it).st !== 'solo').map((it) => label(doc, it)),
    );
    expect(stuck).toEqual([]);
  });

  it('一直答錯也會放行，而且之後還能自己改對', () => {
    const problems = lessons.flatMap((doc) =>
      allLeaves(doc)
        .filter((it) => {
          const failed = fail(it);
          if (!isSettled(failed)) return true;
          if (!isGraded(it)) return false;
          const solved = solve(it, failed);
          return !failed.ask || !!failed.st || solved.st !== 'hinted' || !!solved.ask;
        })
        .map((it) => label(doc, it)),
    );
    expect(problems).toEqual([]);
  });

  it('後面的大題照順序打開，最後整課完成', () => {
    lessons.forEach((doc) => {
      const states: ItemStates = {};
      doc.sections.forEach((section, i) => {
        expect(sectionOpen(doc, i, states), `${doc.lesson_uid} 第 ${i + 1} 大題`).toBe(true);
        allLeaves({ ...doc, sections: [section] }).forEach((it) => {
          states[it.key] = solve(it);
        });
      });
      expect(allSettled(doc, states), doc.lesson_uid).toBe(true);
    });
  });

  it('存檔再讀回來一模一樣，作答紀錄每一題都有題目和答案', () => {
    lessons.forEach((doc) => {
      const items = every(doc, solve);
      const saved = JSON.parse(JSON.stringify(buildProgress(doc, items, [0])));
      expect(saved.allDone, doc.lesson_uid).toBe(true);
      expect(restore(doc, saved)).toEqual({ items: JSON.parse(JSON.stringify(items)), selfCheck: [0] });
      titledItems(doc).forEach(({ item, title }) => {
        expect(title, label(doc, item)).not.toMatch(/^$|\*\*|__|==|\{|\}/);
        expect(answerText(item, items[item.key].a), label(doc, item)).not.toMatch(/^$|undefined|\{|\}/);
      });
      Object.values(saved.answerLog as Record<string, { correctAnswer: unknown }>).forEach((row) =>
        expect(row.correctAnswer).toBeNull(),
      );
    });
  });
});

describe('168 課的畫面', () => {
  const draw = (doc: (typeof lessons)[number], items: ItemStates) =>
    renderToStaticMarkup(<InteractiveSpotlight spotlight={doc} initialState={{ ...buildProgress(doc, items, []) }} />);
  /** 學生看得到的字（輸入框裡學生自己打的不算） */
  const text = (html: string) => {
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    body.querySelectorAll('textarea').forEach((box) => box.remove());
    return body.textContent ?? '';
  };

  it.each([
    ['剛打開', () => ({})],
    ['全部答對', solve],
    ['提示全部用完', fail],
  ] as const)('%s：畫得出來、沒有漏掉的標記語法、每句中文都有注音', (_name, how) => {
    lessons.forEach((doc) => {
      lookup = zhuyinTable(doc.lesson_uid);
      missing.length = 0;
      drawn = 0;
      const html = draw(doc, every(doc, how));
      expect(drawn, doc.lesson_uid).toBeGreaterThan(10); // 真的有畫東西出來
      expect(missing, `${doc.lesson_uid} 查不到注音`).toEqual([]);
      expect(text(html), doc.lesson_uid).not.toMatch(/\*\*|__|==|\{\{|\}\}|\{\w+\}|undefined|NaN|\[object/);
    });
  });

  it('課文抽屜也是', () => {
    lessons.forEach((doc) => {
      if (!doc.passage) return;
      lookup = zhuyinTable(doc.lesson_uid);
      missing.length = 0;
      const html = renderToStaticMarkup(
        <SpotlightTextProvider vocabulary={[]}>
          <PassageDrawer passage={doc.passage} onClose={() => {}} />
        </SpotlightTextProvider>,
      );
      expect(missing, doc.lesson_uid).toEqual([]);
      expect(text(html), doc.lesson_uid).not.toMatch(/\*\*|__|==|\{\{|undefined/);
    });
  });
});

describe('答錯的時候', () => {
  it('不會把正確答案附在存檔的作答紀錄或具體回饋裡', () => {
    lessons.forEach((doc) => {
      allLeaves(doc).forEach((it) => {
        const a = wrongAnswer(it);
        if (a === null) return;
        const { ok, notes } = judge(it, a);
        expect(ok, label(doc, it)).toBe(false);
        // 固定的話只帶數量與現在畫到的位置；課次資料寫的話由內容編輯負責
        notes.forEach((n) => {
          if ('ui' in n && it.type === 'chart') {
            const targets = it.chart.kind === 'pie' ? [it.chart.target] : it.chart.bars!.filter((b) => b.edit).map((b) => b.value);
            expect(targets, label(doc, it)).not.toContain(n.values?.lo);
          }
        });
      });
    });
  });

  it('只有一次就對才算「自己完成」', () => {
    const item = allLeaves(lesson('L0111')).find(isGraded)!;
    const once = check(item, { a: wrongAnswer(item)! }).state;
    expect(once).toMatchObject({ lv: 1 });
    expect(once.st).toBeUndefined();
    expect(solve(item, once).st).toBe('hinted');
  });
});
