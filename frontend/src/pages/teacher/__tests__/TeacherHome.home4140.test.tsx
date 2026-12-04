/**
 * #4140: 首頁 is the class list. The old 首頁 showed stats plus three quick
 * actions that all led to /teacher (班級管理) — a second page listing the
 * same classes again. Now the class cards are on 首頁, grouped by grade
 * (teachers often teach several grades), with 已停用 classes last.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import * as classroomApi from '../../../services/classroomApi';
import type { ClassroomResponse } from '../../../services/classroomApi';
import { compareClassNames, groupClassroomsByGrade } from '../groupClassroomsByGrade';
import { newestRunningTaskByClass, teacherGreetingName } from '../TeacherHome';

vi.mock('../../../services/classroomApi', async () => {
  const actual = await vi.importActual<typeof classroomApi>('../../../services/classroomApi');
  return {
    ...actual,
    listMyClassrooms: vi.fn(),
    listJunyiImportableClasses: vi.fn(),
    listMyPendingInvitations: vi.fn(async () => []),
  };
});

vi.mock('../PendingInvitationsBanner', () => ({ default: () => null }));
vi.mock('../assign/AssignTaskDialog', () => ({
  default: ({ open }: { open: boolean }) => (open ? <div data-testid="assign-dialog" /> : null),
}));
vi.mock('../../../services/teacherApi', async (orig) => ({
  ...(await orig<typeof import('../../../services/teacherApi')>()),
  listTeacherAssignments: vi.fn(async () => ({
    items: [
      // newest first: the closed one is skipped, the newest active one wins
      { id: 92, title: '已關閉的任務', classroom_id: 13, classroom_name: '四甲', grade: 4, classroom_active: true,
        story_id: '1', due_date: null, is_active: false, created_at: '2026-11-03T00:00:00Z', assigned_count: 2, submitted_count: 0 },
      { id: 91, title: '贏得喝采的輸家', classroom_id: 13, classroom_name: '四甲', grade: 4, classroom_active: true,
        story_id: '1', due_date: null, is_active: true, created_at: '2026-11-02T00:00:00Z', assigned_count: 25, submitted_count: 18 },
      { id: 90, title: '更舊的任務', classroom_id: 13, classroom_name: '四甲', grade: 4, classroom_active: true,
        story_id: '1', due_date: null, is_active: true, created_at: '2026-11-01T00:00:00Z', assigned_count: 25, submitted_count: 25 },
    ],
    total: 3,
  })),
}));
vi.mock('../../../components/teacher/SchoolSwitcher', () => ({ default: () => null }));

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, name: '李老師' }, token: 'test-token' }),
}));

vi.mock('../../../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({
    activeSchoolId: 1,
    hasMultipleSchools: false,
    teacherSchoolIds: [],
    studentSchoolIds: [],
    activeView: 'teacher',
    setActiveView: vi.fn(),
    setActiveSchoolId: vi.fn(),
    availableViews: ['teacher'],
  }),
}));

import TeacherHome from '../TeacherHome';

const cls = (over: Partial<ClassroomResponse>): ClassroomResponse => ({
  id: 1,
  name: '班',
  school_id: 1,
  teacher_id: 1,
  grade: 4,
  is_active: true,
  created_at: '2026-10-01T00:00:00Z',
  student_count: 0,
  pk_human: false,
  league: false,
  live_quiz: false,
  ...over,
});

const CLASSES: ClassroomResponse[] = [
  cls({ id: 11, name: '六甲', grade: 6 }),
  cls({ id: 12, name: '四乙', grade: 4 }),
  cls({ id: 13, name: '四甲', grade: 4 }),
  cls({ id: 14, name: '舊班', grade: 4, is_active: false }),
  cls({ id: 15, name: '社團', grade: null }),
];

const LocationProbe: React.FC = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
};

function renderHome() {
  return render(
    <MemoryRouter initialEntries={['/teacher-home']}>
      <Routes>
        <Route path="/teacher-home" element={<TeacherHome />} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('groupClassroomsByGrade (#4140)', () => {
  it('groups active classes by grade ascending, 未設定年級 after, 已停用 last', () => {
    const groups = groupClassroomsByGrade(CLASSES);
    expect(groups.map((g) => g.label)).toEqual(['4 年級', '6 年級', '未設定年級', '已停用']);
    // input order (四乙 before 四甲) is kept by the grouping itself
    expect(groups[0].classrooms.map((c) => c.name)).toEqual(['四乙', '四甲']);
    expect(groups[3].classrooms.map((c) => c.name)).toEqual(['舊班']);
  });

  it('returns no groups for no classes', () => {
    expect(groupClassroomsByGrade([])).toEqual([]);
  });
});

describe('compareClassNames (#4140)', () => {
  it('orders heavenly stems 甲乙丙丁, not by stroke count', () => {
    expect(['四年丙班', '四年乙班', '四年甲班'].sort(compareClassNames)).toEqual(['四年甲班', '四年乙班', '四年丙班']);
  });
  it('orders numbers numerically', () => {
    expect(['五年10班', '五年3班', '五年1班'].sort(compareClassNames)).toEqual(['五年1班', '五年3班', '五年10班']);
  });
});

describe('newestRunningTaskByClass (#4140)', () => {
  const t = (id: number, over: Record<string, unknown>) =>
    ({ id, classroom_id: 1, is_active: true, due_date: null, ...over }) as never;
  it('prefers a running task over a newer past-due one, and skips closed ones', () => {
    const now = new Date('2026-11-24T00:00:00Z');
    const items = [t(3, { is_active: false }), t(2, { due_date: '2026-11-01T00:00:00Z' }), t(1, { due_date: '2026-12-01T00:00:00Z' })];
    expect(newestRunningTaskByClass(items, now).get(1)?.id).toBe(1);
  });
  it('falls back to the newest past-due task when nothing is running', () => {
    const now = new Date('2026-11-24T00:00:00Z');
    const items = [t(2, { due_date: '2026-11-10T00:00:00Z' }), t(1, { due_date: '2026-11-01T00:00:00Z' })];
    expect(newestRunningTaskByClass(items, now).get(1)?.id).toBe(2);
  });
});

describe('teacherGreetingName (#1984)', () => {
  it('does not repeat 老師 when the name already ends with it', () => {
    expect(teacherGreetingName('李老師')).toBe('李老師');
  });
  it('adds 老師 after a plain name', () => {
    expect(teacherGreetingName('王小明')).toBe('王小明 老師');
  });
});

describe('TeacherHome — 首頁 is the class list (#4140)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(classroomApi.listMyClassrooms).mockResolvedValue({ items: CLASSES, total: CLASSES.length });
  });

  it('greets the teacher and offers 建立班級', async () => {
    renderHome();
    expect(await screen.findByRole('heading', { level: 1, name: '歡迎回來，李老師' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '建立班級' })).toBeInTheDocument();
  });

  it('lists 四甲 before 四乙 inside a grade', async () => {
    renderHome();
    const grade4 = await screen.findByRole('region', { name: /4 年級/ });
    const names = within(grade4).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(names).toEqual(['四甲', '四乙']);
  });

  it('shows one section per grade, with 已停用 last', async () => {
    renderHome();
    await screen.findByText('四甲');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent?.replace(/\d+ 班$/, ''));
    expect(headings).toEqual(['4 年級', '6 年級', '未設定年級', '已停用']);
    const grade4 = screen.getByRole('region', { name: /4 年級/ });
    expect(within(grade4).getByText('四甲')).toBeInTheDocument();
    expect(within(grade4).queryByText('六甲')).toBeNull();
  });

  it('no longer shows the old stats and quick actions', async () => {
    renderHome();
    await screen.findByText('四甲');
    expect(screen.queryByText('管理班級')).toBeNull();
    expect(screen.queryByText('查看報告')).toBeNull();
    expect(screen.queryByText('學生總數')).toBeNull();
  });

  it('shows the class\'s newest running task on its card; one tap opens its result page', async () => {
    renderHome();
    const task = await screen.findByRole('button', { name: '四甲 進行中的任務：贏得喝采的輸家，已交 18 / 25' });
    expect(screen.queryByText('已關閉的任務')).toBeNull();
    fireEvent.click(task);
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/classroom/13');
  });

  it('has a 「＋ 指派任務」 button that opens the shared dialog', async () => {
    renderHome();
    fireEvent.click(await screen.findByRole('button', { name: '＋ 指派任務' }));
    expect(screen.getByTestId('assign-dialog')).toBeInTheDocument();
  });

  it('opens a class from its card', async () => {
    renderHome();
    fireEvent.click(await screen.findByText('四甲'));
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/classroom/13');
  });
});
