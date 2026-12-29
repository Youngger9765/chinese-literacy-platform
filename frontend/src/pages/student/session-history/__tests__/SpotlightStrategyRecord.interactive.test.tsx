import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { buildProgress } from '../../../../components/interactive-spotlight/progress';
import type { InteractiveSpotlight } from '../../../../components/interactive-spotlight/types';
import { SpotlightStrategyRecord } from '../SpotlightStrategyRecord';

vi.mock('../ReportSectionAccordion', () => ({
  ReportSectionAccordion: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const doc: InteractiveSpotlight = {
  lesson_uid: 'L0000',
  sections: [
    {
      title: '一',
      items: [
        { type: 'choice', key: 'a', prompt: '哪一個？', options: ['甲', '乙'], answer: 1 },
        { type: 'inline', key: 'b', prompt: '填一填', text: '他很{{高}}' },
        { type: 'open', key: 'c', prompt: '你呢？', followups: ['為什麼？'] },
        { type: 'text', key: 'd', prompt: '沒寫的題目' },
      ],
    },
  ],
};

it('老師看得到每一題寫了什麼、是自己完成還是要問老師', () => {
  const stepData = buildProgress(
    doc,
    {
      a: { a: [1], chk: [1], first: [0], lv: 1, st: 'hinted' },
      b: { a: ['瘦'], chk: ['矮'], first: ['矮'], lv: 3, ask: true },
      c: { a: '我會先問', chk: '我會先問', first: '我會先問', fu: ['比較清楚'], st: 'solo' },
    },
    [],
  );
  render(<SpotlightStrategyRecord stepData={stepData} interactive={doc} />);
  const page = document.body.textContent!;
  expect(page).toContain('共 4 題：⭐ 自己完成 1　💡 看提示完成 1　🙋 要問老師 1');
  expect(page).toMatch(/哪一個？💡 看提示完成第一次：甲最後一次：乙/);
  expect(page).toMatch(/填一填🙋 要問老師他很【矮】/); // 還沒按檢查的「瘦」不算
  expect(page).toMatch(/你呢？✍️ 開放題我會先問追問：為什麼？比較清楚/);
  expect(screen.queryByText(/沒寫的題目/)).toBeNull();
});
