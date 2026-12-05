/**
 * #4140: 課文庫 — lessons by grade (試做 / 指派), each class's self-study
 * shelf (was 自學課文庫 inside the class), and 自建教材 (was the orphan
 * /teacher/my-texts).
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Story } from '../../../types';

vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));

const story = (id: string, title: string, grade: string) =>
  ({ id, title, grade, level: grade, content: [], thumbnail: '', category: 'Daily', filename: '' }) as Story;

vi.mock('../../../services/api', () => ({
  fetchStories: vi.fn(async () => ({
    stories: [story('1', '贏得喝采的輸家', '4'), story('2', '古詩兩首', '文言文'), story('3', '穿越極限的跑者', '6')],
  })),
}));
vi.mock('../../../services/classroomApi', () => ({
  listMyClassrooms: vi.fn(async () => ({
    items: [
      { id: 20, name: '六年甲班', grade: 6, is_active: true },
      { id: 10, name: '四年甲班', grade: 4, is_active: true },
    ],
    total: 2,
  })),
}));
vi.mock('../TextManagementTab', () => ({
  default: ({ classroomId }: { classroomId: number }) => <div data-testid="shelf">shelf-{classroomId}</div>,
}));
vi.mock('../MyTextsTab', () => ({ default: () => <div data-testid="my-texts" /> }));
vi.mock('../assign/AssignTaskDialog', () => ({
  default: ({ open, initialStoryId }: { open: boolean; initialStoryId?: string }) =>
    open ? <div data-testid="assign-dialog">{initialStoryId}</div> : null,
}));

import TeacherLibraryPage from '../TeacherLibraryPage';

const renderAt = (url = '/teacher/library') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <TeacherLibraryPage />
    </MemoryRouter>,
  );

describe('課文庫 (#4140)', () => {
  it('lists lessons by grade, each with 我來試做 and 指派', async () => {
    renderAt();
    const grade4 = await screen.findByRole('region', { name: /4 年級/ });
    expect(within(grade4).getByText('贏得喝采的輸家')).toBeInTheDocument();
    expect(within(grade4).getByRole('link', { name: '我來試做' })).toHaveAttribute('href', '/learn/1/lesson-intro');
    expect(screen.getByRole('region', { name: /文言文/ })).toBeInTheDocument();
  });

  it('narrows by grade chip and by search', async () => {
    renderAt();
    await screen.findByRole('region', { name: /4 年級/ });
    fireEvent.click(screen.getByRole('button', { name: '6 年級' }));
    expect(screen.queryByRole('region', { name: /4 年級/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '全部' }));
    fireEvent.change(screen.getByLabelText('搜尋課文'), { target: { value: '古詩' } });
    expect(screen.getByText('古詩兩首')).toBeInTheDocument();
    expect(screen.queryByText('贏得喝采的輸家')).toBeNull();
  });

  it('指派 opens the shared dialog with that lesson picked', async () => {
    renderAt();
    const grade6 = await screen.findByRole('region', { name: /6 年級/ });
    fireEvent.click(within(grade6).getByRole('button', { name: '指派' }));
    expect(screen.getByTestId('assign-dialog')).toHaveTextContent('3');
  });

  it('班級自學書架 shows the lowest-grade class first', async () => {
    renderAt('/teacher/library?view=shelf');
    expect(await screen.findByTestId('shelf')).toHaveTextContent('shelf-10');
  });

  it('我的自建教材 is the old /teacher/my-texts content', () => {
    renderAt('/teacher/library?view=mine');
    expect(screen.getByTestId('my-texts')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '我的自建教材' })).toHaveAttribute('aria-selected', 'true');
  });
});
