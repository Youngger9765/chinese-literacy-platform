import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import InteractiveSpotlight from '../InteractiveSpotlight';
import type { SpotlightProgress } from '../progress';
import type { InteractiveSpotlight as Doc } from '../types';

vi.mock('../../../context/ZhuyinContext', () => ({ useZhuyin: () => ({ processLinesSelective: () => null }) }));
afterEach(cleanup);

const doc: Doc = {
  lesson_uid: 'L0000',
  spotlight: '找線索',
  passage: { title: '課文名', paras: ['第一段', { h: '小標' }, '第二段'] },
  sections: [
    {
      title: '一、選一選',
      items: [
        { type: 'choice', key: 'q1', prompt: '哪一個？', options: ['甲', '乙'], answer: 1, optionHints: { 0: '甲是誰？' }, hints: ['看第一段', '看第二段'], explain: '因為乙' },
      ],
    },
    {
      title: '二、排一排',
      lockUntilPrev: true,
      items: [
        { type: 'order', key: 'q2', prompt: '排順序', items: ['早', '中', '晚'] },
        { type: 'open', key: 'q3', prompt: '你呢？', followups: ['為什麼？'], perspectives: ['也有人這樣想'] },
      ],
    },
  ],
  takeaway: '學到了',
  selfCheck: ['我會找線索'],
};

const setup = (initialState?: Record<string, unknown>) => {
  const onChange = vi.fn<(p: SpotlightProgress) => void>();
  const onComplete = vi.fn();
  const view = render(<InteractiveSpotlight spotlight={doc} initialState={initialState} onChange={onChange} onComplete={onComplete} />);
  const item = (key: string) => within(view.container.querySelector<HTMLElement>(`[data-item="${key}"]`)!);
  const last = () => onChange.mock.lastCall![0];
  return { ...view, onChange, onComplete, item, last };
};
const button = (scope: { getByRole: typeof screen.getByRole }, name: string | RegExp) => scope.getByRole('button', { name });

describe('互動聚光燈', () => {
  it('打開來不會自己存檔', () => {
    expect(setup().onChange).not.toHaveBeenCalled();
  });

  it('答錯給提示、不給答案；答對才打開下一大題', () => {
    const { item, last } = setup();
    expect(screen.getByText(/先完成前面的題目/)).toBeTruthy();
    fireEvent.click(button(item('q1'), '檢查'));
    expect(screen.getByText(/先選一個答案/)).toBeTruthy();

    fireEvent.click(button(item('q1'), '甲'));
    fireEvent.click(button(item('q1'), '檢查'));
    expect(screen.getByText('甲是誰？')).toBeTruthy();
    expect(screen.getByText('看第一段')).toBeTruthy();
    expect(screen.queryByText('看第二段')).toBeNull();
    expect(screen.queryByText('因為乙')).toBeNull();
    expect(last()).toMatchObject({ feedback: { q1: false }, allDone: false });

    fireEvent.click(button(item('q1'), '乙'));
    fireEvent.click(button(item('q1'), '檢查'));
    expect(screen.getByText('因為乙')).toBeTruthy();
    expect(last()).toMatchObject({
      feedback: { q1: true },
      counts: { hinted: 1, solo: 0 },
      answerLog: { q1: { firstAnswer: '甲', latestAnswer: '乙', correctAnswer: null } },
    });
    expect(screen.queryByText(/先完成前面的題目/)).toBeNull();
    expect(button(item('q1'), '甲').hasAttribute('disabled')).toBe(true);
  });

  it('全部做完才通知完成，自我檢核也存下來；重新打開畫面一樣', () => {
    const { item, last, onComplete, unmount } = setup();
    fireEvent.click(button(item('q1'), '乙'));
    fireEvent.click(button(item('q1'), '檢查'));

    for (let i = 0; i < 10; i++) {
      const at = [...document.querySelectorAll('[data-id]')].map((li) => Number((li as HTMLElement).dataset.id));
      const k = at.findIndex((v, n) => n > 0 && v < at[n - 1]);
      if (k < 0) break;
      fireEvent.click(item('q2').getAllByRole('button', { name: '往上移' })[k]);
    }
    fireEvent.click(button(item('q2'), '檢查'));
    fireEvent.change(item('q3').getByLabelText('作答區'), { target: { value: '我覺得應該先問清楚' } });
    fireEvent.click(button(item('q3'), '寫好了'));
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.change(item('q3').getByLabelText('追問 1 作答'), { target: { value: '比較不會誤會' } });
    fireEvent.click(item('q3').getAllByRole('button', { name: '寫好了' })[1]);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.getByText('學到了')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox'));
    expect(onComplete).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(JSON.stringify(last()));
    expect(saved).toMatchObject({ allDone: true, selfCheck: [0], counts: { total: 3, solo: 3 } });
    expect(Object.keys(saved.feedback)).toEqual(['q1', 'q2']); // 開放題不算對錯

    unmount();
    const again = setup(saved);
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByDisplayValue('比較不會誤會')).toBeTruthy();
    expect(again.onChange).not.toHaveBeenCalled();
    expect(again.onComplete).not.toHaveBeenCalled();
  });

  it('課文抽屜：開得了、段落有編號、Esc 關掉後焦點回到按鈕', () => {
    setup();
    const open = screen.getByRole('button', { name: /看課文/ });
    open.focus();
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('2').nextElementSibling?.textContent).toBe('第二段');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it('舊版聚光燈留下的作答不會拿來用', () => {
    setup({ renderer: 'spotlight_v2', items: { q1: { st: 'solo' } }, feedback: { a: true } });
    expect(screen.getByText('0 / 3')).toBeTruthy();
  });
});
