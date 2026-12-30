/**
 * 「看得到的都填了，就要交得出去」（#4205）。
 *
 * 2026-12 逐課實測，56 課把畫面上能填的全部填完，提交鈕仍然是灰的。每一種形狀都是
 * 畫面、計數、送出三邊各自判斷「哪裡是空格」而對不起來。所以這裡不測內部函式，
 * 只做學生會做的事：把畫面上每個能填的都填滿 → 按提交 → 看送出去的每一格。
 *
 * 句子取自真的教材，涵蓋全站出現過的混合形狀。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import StoryStructureTable from '../StoryStructureTable';

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ token: 'test', user: { id: 1, role: 'student' } }),
}));

type Cell = Record<string, unknown> & { label: string; value: string };
const GAP = '【　　　】';
let sent: Record<string, unknown>[] | null;

beforeEach(() => {
  sent = null;
  global.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body)).answers;
    return { ok: true, status: 200, json: async () => ({ results: [], score: 0 }) } as Response;
  }) as unknown as typeof fetch;
});

/** 後端送出的形狀：版面那份帶 `row_index` 指回批改那份。 */
function table(rows: (Cell & { sub_rows?: Cell[] })[]) {
  return {
    title: '文章重點表',
    layout: 'worksheet_table' as const,
    rows,
    worksheet_rows: rows.map((r, row_index) =>
      r.sub_rows
        ? { kind: 'section_block', row_index, section: r.label,
            items: r.sub_rows.map(({ label, value }) => ({ label, value })) }
        : { kind: 'pair', row_index, label: r.label, value: r.value },
    ),
  };
}

function show(rows: (Cell & { sub_rows?: Cell[] })[]) {
  render(<StoryStructureTable storyId="1" structure={table(rows) as never} showCoach={false} />);
  const submit = document.querySelector('[data-story-structure-submit]') as HTMLButtonElement;
  return {
    submit,
    inputs: () => screen.queryAllByRole('textbox') as HTMLInputElement[],
    groups: () => [...document.querySelectorAll<HTMLElement>(
      '[data-story-structure-interactive=inline_choice],[data-story-structure-interactive=checkbox]',
    )],
  };
}

/** 每個輸入框填不同的字、每組選項點第一個。 */
function fillEverythingVisible(ui: ReturnType<typeof show>) {
  ui.inputs().forEach((_, i) => fireEvent.change(ui.inputs()[i], { target: { value: `字${i}` } }));
  ui.groups().forEach((_, i) => {
    const g = ui.groups()[i];
    fireEvent.click(within(g).queryAllByRole('button')[0] ?? g.querySelector('input')!);
  });
}

async function submitAll(ui: ReturnType<typeof show>) {
  expect(ui.submit.disabled).toBe(true);
  fillEverythingVisible(ui);
  expect(ui.submit.disabled).toBe(false);
  fireEvent.click(ui.submit);
  await waitFor(() => expect(sent).not.toBeNull());
  return sent!;
}

describe('文章重點表：看得到的都填了就能提交，而且每一格都送出去', () => {
  it('一句話裡填空跟選擇混在一起', async () => {
    const ui = show([{
      label: '定義', interactive_type: 'inline_choice',
      value: `微歧視是${GAP}的歧視，說話的人多半${GAP}自己有惡意，但對方會覺得${GAP}。`,
      blanks: [{}, { options: ['知道', '不知道'] }, {}],
    }]);
    expect(ui.inputs()).toHaveLength(2);
    expect(ui.groups()).toHaveLength(1);
    expect(await submitAll(ui)).toEqual([
      expect.objectContaining({ row_index: 0, blank_index: 0, value: '字0' }),
      expect.objectContaining({ row_index: 0, blank_index: 1, selected_option: 0 }),
      expect.objectContaining({ row_index: 0, blank_index: 2, value: '字1' }),
    ]);
  });

  it('列名跟內容各有空格：兩格各填各的，不連動', async () => {
    const ui = show([{
      label: `原因：${GAP}`, value: `因為${GAP}，所以他決定放棄。`, interactive_type: 'fill_blank',
    }]);
    expect(ui.inputs()).toHaveLength(2);
    fillEverythingVisible(ui);
    expect(ui.inputs().map((i) => i.value)).toEqual(['字0', '字1']);
    fireEvent.click(ui.submit);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent!.map((a) => [a.blank_index, a.value])).toEqual([[0, '字0'], [1, '字1']]);
  });

  it('勾選題看得到題幹，題幹裡的空格也要能填', async () => {
    const ui = show([{
      label: '結果', interactive_type: 'checkbox', value: `他得到${GAP}。這代表：\n①甲 ②乙`,
      stem: `他得到${GAP}。這代表：`, options: ['甲', '乙'], blanks: [{}],
    }]);
    expect(screen.getByText(/這代表：/)).toBeInTheDocument();
    expect(ui.inputs()).toHaveLength(1);
    const answers = await submitAll(ui);
    expect(answers).toHaveLength(2);
    expect(answers).toContainEqual(expect.objectContaining({ row_index: 0, selected_options: [0] }));
    expect(answers).toContainEqual(expect.objectContaining({ row_index: 0, blank_index: 0, value: '字0' }));
  });

  it('同一格有好幾題：選項畫在第 1 題下面，後面幾題的空格接著數', async () => {
    const ui = show([{
      label: '國中時期', interactive_type: 'checkbox', value: '',
      stem: `1.她${GAP}，做了什麼？(多選)`, options: ['甲', '乙'],
      stem_after: `2.「既然無路可退，就${GAP}，用成績證明自己。」\n3.獲得${GAP}。`,
      blanks: [{}, { options: ['正面迎擊', '沮喪逃避'] }, {}],
    }]);
    const text = document.querySelector('[data-story-structure-table] tbody')!.textContent!;
    const order = ['做了什麼？', '甲', '既然無路可退', '正面迎擊', '用成績證明自己', '3.獲得'];
    expect(order.map((w) => text.indexOf(w))).toEqual(
      [...order.map((w) => text.indexOf(w))].sort((a, b) => a - b),
    );
    expect(order.every((w) => text.includes(w))).toBe(true);
    const answers = await submitAll(ui);
    expect(answers).toHaveLength(4);
    expect(answers).toContainEqual(expect.objectContaining({ blank_index: 0, value: '字0' }));
    expect(answers).toContainEqual(expect.objectContaining({ blank_index: 1, selected_option: 0 }));
    expect(answers).toContainEqual(expect.objectContaining({ blank_index: 2, value: '字1' }));
    expect(answers).toContainEqual(expect.objectContaining({ selected_options: [0] }));
  });

  it('區段標題自己有空格', async () => {
    const ui = show([{
      label: `段落${GAP}`, value: '', interactive_type: 'fill_blank', blank_in_label: true,
      sub_rows: [
        { label: '事件', value: `他${GAP}了。`, interactive_type: 'fill_blank' },
        { label: '感受', value: '很開心', interactive_type: 'display' },
      ],
    }]);
    expect(ui.inputs()).toHaveLength(2);
    const answers = await submitAll(ui);
    expect(answers.map((a) => [a.row_index, a.sub_row_index, a.blank_index])).toEqual([
      [0, undefined, 0], [0, 0, 0],
    ]);
  });

  it('原稿印好的中括號照樣顯示，但不是空格', async () => {
    const ui = show([{ label: '人物', value: `〖王戎〗是${GAP}的人。`, interactive_type: 'fill_blank' }]);
    expect(screen.getByText('【王戎】是')).toBeInTheDocument();
    expect(ui.inputs()).toHaveLength(1);
    expect(await submitAll(ui)).toHaveLength(1);
  });

  it('標籤一樣的兩列，用 row_index 對到自己那一列', async () => {
    const ui = show([
      { label: '感受', value: `先是${GAP}。`, interactive_type: 'fill_blank' },
      { label: '感受', value: '【　　　】這樣。', interactive_type: 'fill_blank' },
      { label: '感受', value: '沒有空格', interactive_type: 'display' },
    ]);
    expect((await submitAll(ui)).map((a) => [a.row_index, a.value])).toEqual([[0, '字0'], [1, '字1']]);
  });
});
