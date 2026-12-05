/**
 * #4140: 所有任務 lists every task across the teacher's classes (it used to be
 * 作業管理: one class from a dropdown, opening on the first class listed).
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { TeacherAssignmentOverviewItem } from '../../../services/teacherApi';

vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('../assign/AssignTaskDialog', () => ({ default: () => null }));

const item = (over: Partial<TeacherAssignmentOverviewItem>): TeacherAssignmentOverviewItem => ({
  id: 1, title: '任務', story_id: '1', classroom_id: 10, classroom_name: '四年甲班', grade: 4,
  classroom_active: true, due_date: null, is_active: true, created_at: '2026-11-01T00:00:00Z',
  assigned_count: 3, submitted_count: 1, ...over,
});

const ITEMS = [
  item({ id: 1, title: '贏得喝采的輸家', classroom_id: 10, classroom_name: '四年甲班' }),
  item({ id: 2, title: '穿越極限的跑者', classroom_id: 20, classroom_name: '六年甲班', grade: 6, assigned_count: 5, submitted_count: 5 }),
  item({ id: 3, title: '古詩兩首', classroom_id: 10, due_date: '2020-01-01T00:00:00Z' }),
  item({ id: 4, title: '最美的畫面', classroom_id: 20, classroom_name: '六年甲班', grade: 6, is_active: false }),
];

vi.mock('../../../services/teacherApi', async (orig) => ({
  ...(await orig<typeof import('../../../services/teacherApi')>()),
  listTeacherAssignments: vi.fn(async () => ({ items: ITEMS, total: ITEMS.length })),
}));

import TeacherAssignmentsPage, { taskStatus } from '../TeacherAssignmentsPage';
import { allTasksBackSearch } from '../allTasksFilters';

const LocationProbe: React.FC = () => {
  const l = useLocation();
  return <div data-testid="location">{l.pathname + l.search}</div>;
};

function renderAt(url = '/teacher/assignments') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/teacher/assignments" element={<TeacherAssignmentsPage />} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

const titles = () =>
  within(screen.getByRole('list', { name: '任務列表' }))
    .getAllByRole('button')
    .map((b) => b.textContent ?? '');

describe('taskStatus', () => {
  it('is 已關閉 for inactive, 已截止 past the due date, otherwise 進行中', () => {
    expect(taskStatus({ is_active: false, due_date: null })).toBe('closed');
    expect(taskStatus({ is_active: true, due_date: '2020-01-01T00:00:00Z' })).toBe('overdue');
    expect(taskStatus({ is_active: true, due_date: null })).toBe('open');
  });
});

describe('所有任務 (#4140)', () => {
  it('opens on 進行中 tasks from every class, with counts per status', async () => {
    renderAt();
    await screen.findByRole('list', { name: '任務列表' });
    expect(titles().join('|')).toMatch(/贏得喝采的輸家.*\|.*穿越極限的跑者/);
    expect(titles()).toHaveLength(2);
    expect(screen.getByRole('button', { name: '進行中 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '已截止 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '已關閉 1' })).toBeInTheDocument();
  });

  it('filters by status and by class (?classroom=)', async () => {
    renderAt('/teacher/assignments?classroom=20');
    await screen.findByRole('list', { name: '任務列表' });
    expect(titles()).toHaveLength(1);
    expect(titles()[0]).toContain('穿越極限的跑者');
    fireEvent.click(screen.getByRole('button', { name: '已關閉 1' }));
    expect(titles()[0]).toContain('最美的畫面');
  });

  it('opens a task inside its class', async () => {
    renderAt();
    fireEvent.click((await screen.findAllByRole('button', { name: /贏得喝采的輸家/ }))[0]);
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/classroom/10?tab=assignments&assignment=1&from=all');
  });

  it('?status=closed (the class page\'s 已關閉的任務 link) opens on 已關閉', async () => {
    renderAt('/teacher/assignments?classroom=20&status=closed');
    await screen.findByRole('list', { name: '任務列表' });
    expect(screen.getByRole('button', { name: '已關閉 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(titles()).toHaveLength(1);
    expect(titles()[0]).toContain('最美的畫面');
  });

  it('a task opened from a filtered list carries the filters, for its 「← 回所有任務」', async () => {
    renderAt('/teacher/assignments?classroom=20');
    await screen.findByRole('list', { name: '任務列表' });
    fireEvent.click(screen.getByRole('button', { name: '已關閉 1' }));
    fireEvent.click(screen.getByRole('button', { name: /最美的畫面/ }));
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/teacher/classroom/20?tab=assignments&assignment=4&from=all&back=classroom%3D20%26status%3Dclosed',
    );
  });
});

describe('allTasksBackSearch', () => {
  it('keeps the class and status filters', () => {
    expect(allTasksBackSearch('classroom=20&status=closed')).toBe('?classroom=20&status=closed');
  });
  it('drops anything else, and values that are not real filters', () => {
    expect(allTasksBackSearch('classroom=abc&status=evil&next=//x.example')).toBe('');
    expect(allTasksBackSearch('status=overdue&tab=x')).toBe('?status=overdue');
    expect(allTasksBackSearch(null)).toBe('');
  });
});
