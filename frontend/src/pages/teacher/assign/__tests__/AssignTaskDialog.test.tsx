/**
 * #4140: one 指派任務 dialog for every entry point (首頁, a class's 指派任務
 * tab, 所有任務, 課文庫). Lessons are searchable and grouped by grade instead of
 * one flat ~179-option dropdown; classes are picked across grades at once.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Story } from '../../../../types';
import { groupStoriesByGrade } from '../storyGroups';

const createAssignment = vi.fn();

vi.mock('../../../../contexts/AuthContext', () => ({
  useAuth: () => ({ token: 'test-token', user: { id: 1 } }),
}));

vi.mock('../../../../services/api', () => ({
  fetchStories: vi.fn(async () => ({ stories: STORIES })),
}));

vi.mock('../../../../services/assignmentApi', async (orig) => ({
  ...(await orig<typeof import('../../../../services/assignmentApi')>()),
  createAssignment: (...args: unknown[]) => createAssignment(...args),
}));

vi.mock('../../../../services/classroomApi', () => ({
  listMyClassrooms: vi.fn(async () => ({
    items: [
      { id: 10, name: '四年甲班', grade: 4, is_active: true },
      { id: 11, name: '四年乙班', grade: 4, is_active: true },
      { id: 20, name: '六年甲班', grade: 6, is_active: true },
      { id: 30, name: '舊班', grade: 5, is_active: false },
    ],
    total: 4,
  })),
  getClassroomDetail: vi.fn(async (_t: string, id: number) => ({
    id,
    students: [
      { id: 101, name: '小明' },
      { id: 102, name: '小華' },
    ],
  })),
}));

const story = (id: string, title: string, grade: string): Story =>
  ({ id, title, grade, level: grade, content: [], thumbnail: '', category: 'Daily', filename: '' }) as Story;

const STORIES: Story[] = [
  story('1', '贏得喝采的輸家', '4'),
  story('2', '最美的畫面', '4'),
  story('3', '古詩兩首', '文言文'),
  story('4', '穿越極限的跑者', '6'),
];

import AssignTaskDialog from '../AssignTaskDialog';

describe('groupStoriesByGrade (#4140)', () => {
  it('orders numeric grades first, then the named groups', () => {
    expect(groupStoriesByGrade(STORIES).map((g) => g.label)).toEqual(['4 年級', '6 年級', '文言文']);
  });
  it('filters by title', () => {
    const groups = groupStoriesByGrade(STORIES, '跑者');
    expect(groups.map((g) => g.stories.map((s) => s.title))).toEqual([['穿越極限的跑者']]);
  });
});

describe('AssignTaskDialog (#4140)', () => {
  beforeEach(() => {
    createAssignment.mockReset();
    createAssignment.mockResolvedValue({ id: 1 });
  });

  it('groups lessons by grade and filters them by the search box', async () => {
    render(<AssignTaskDialog open onClose={vi.fn()} />);
    const list = await screen.findByRole('radiogroup', { name: '課文' });
    expect(within(list).getByText('4 年級')).toBeInTheDocument();
    expect(within(list).getByText('文言文')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('搜尋課文'), { target: { value: '古詩' } });
    expect(within(list).getByText('古詩兩首')).toBeInTheDocument();
    expect(within(list).queryByText('最美的畫面')).toBeNull();
  });

  it('ticks the class it was opened from, lists only active classes, grouped by grade', async () => {
    render(<AssignTaskDialog open onClose={vi.fn()} initialClassroomIds={[11]} />);
    expect(await screen.findByRole('checkbox', { name: '四年乙班' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '四年甲班' })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: '舊班' })).toBeNull();
    const classes = screen.getByRole('group', { name: '2. 派給哪些班' });
    expect(within(classes).getByText('4 年級')).toBeInTheDocument();
    expect(within(classes).getByText('6 年級')).toBeInTheDocument();
  });

  it('offers 部分學生 only when exactly one class is picked', async () => {
    render(<AssignTaskDialog open onClose={vi.fn()} initialClassroomIds={[10]} />);
    expect(await screen.findByRole('radio', { name: /部分學生/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '六年甲班' }));
    expect(screen.queryByRole('radio', { name: /部分學生/ })).toBeNull();
  });

  it('assigns one lesson to several classes across grades in one go', async () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(<AssignTaskDialog open onClose={onClose} onCreated={onCreated} initialClassroomIds={[10]} />);
    fireEvent.click(await screen.findByRole('radio', { name: '最美的畫面' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '六年甲班' }));
    fireEvent.click(screen.getByRole('button', { name: '指派' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(createAssignment.mock.calls.map((c) => c[1])).toEqual([10, 20]);
    expect(createAssignment.mock.calls[0][2]).toMatchObject({ story_id: '2' });
    expect(createAssignment.mock.calls[0][2]).not.toHaveProperty('student_ids');
    expect(onCreated).toHaveBeenCalledWith({ storyId: '2', classroomIds: [10, 20] });
  });

  it('sends student_ids for 部分學生 in a single class', async () => {
    render(<AssignTaskDialog open onClose={vi.fn()} initialClassroomIds={[10]} initialStoryId="1" />);
    fireEvent.click(await screen.findByRole('radio', { name: /部分學生/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: '小華' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '指派' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '指派' }));
    await waitFor(() => expect(createAssignment).toHaveBeenCalled());
    expect(createAssignment.mock.calls[0][2]).toMatchObject({ story_id: '1', student_ids: [102] });
  });

  it('cannot submit without a lesson and a class', async () => {
    render(<AssignTaskDialog open onClose={vi.fn()} />);
    await screen.findByRole('radiogroup', { name: '課文' });
    expect(screen.getByRole('button', { name: '指派' })).toBeDisabled();
  });

  it('on a partial failure keeps only the failed class ticked and says which one', async () => {
    createAssignment.mockImplementation(async (_t: string, id: number) => {
      if (id === 20) throw new Error('boom');
      return { id: 1 };
    });
    const onClose = vi.fn();
    render(<AssignTaskDialog open onClose={onClose} initialClassroomIds={[10, 20]} initialStoryId="1" />);
    await screen.findByRole('checkbox', { name: '六年甲班' });
    fireEvent.click(screen.getByRole('button', { name: '指派' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('已派給 四年甲班；六年甲班 沒有派成功');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: '四年甲班' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '六年甲班' })).toBeChecked();
  });
});
