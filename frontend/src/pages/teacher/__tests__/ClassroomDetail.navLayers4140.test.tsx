/**
 * #4140: teachers could not read the class page — the app nav, a persistent
 * 「我的班級」 column, the class tabs and 班級數據's own sub-menu stood side by
 * side (four nav layers). The class page now has:
 *   - no class column at any width (it replaced #3424's `xl:` column)
 *   - the class name as the title, which is the class switcher, on every width
 *   - tabs 指派任務（預設）/ 班級數據 / 班級設定 — no 跨班賽季 tab
 *   - a brand-new class with no students opening on 班級設定 (add students first)
 *   - old ?tab=league links sent to /teacher/league with the class selected
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import ClassroomDetail from '../ClassroomDetail';
import type { ClassroomDetailResponse } from '../../../services/classroomApi';

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ token: 'test-token', user: { id: 1, role: 'teacher' } }),
}));

vi.mock('../../../services/classroomApi', () => ({
  getClassroomDetail: vi.fn(() => new Promise(() => {})),
  updateClassroom: vi.fn(),
  addStudent: vi.fn(),
  removeStudent: vi.fn(),
  exportClassroomReport: vi.fn(),
  regenerateClassroomCode: vi.fn(),
  deleteClassroom: vi.fn(),
  ClassroomApiError: class ClassroomApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.name = 'ClassroomApiError';
      this.status = status;
    }
  },
}));

vi.mock('../StudentProgressTab', () => ({ default: () => <div data-testid="student-progress-tab" /> }));
vi.mock('../TextManagementTab', () => ({ default: () => <div data-testid="text-management-tab" /> }));
vi.mock('../StudentListTab', () => ({ default: () => <div data-testid="student-list-tab" /> }));
vi.mock('../ClassroomAnalytics', () => ({ default: () => <div data-testid="classroom-analytics" /> }));
vi.mock('../CrossTextAnalytics', () => ({ default: () => <div data-testid="cross-text-analytics" /> }));
vi.mock('../../components/teacher/AtRiskStudents', () => ({ default: () => <div data-testid="at-risk-students" /> }));
vi.mock('../ErrorHeatmapTab', () => ({ default: () => <div data-testid="error-heatmap-tab" /> }));
vi.mock('../CoTeachingTab', () => ({ default: () => <div data-testid="co-teaching-tab" /> }));
vi.mock('../ClassroomPkSettingsPanel', () => ({ default: () => <div data-testid="pk-settings" /> }));
vi.mock('../panel/TodayOverviewTab', () => ({ default: () => <div data-testid="today-overview-tab" /> }));
vi.mock('../panel/AssignmentsPanel', () => ({ default: () => <div data-testid="assignments-panel" /> }));
vi.mock('../panel/ClassDataTab', () => ({ default: () => <div data-testid="class-data-tab" /> }));
vi.mock('../panel/ClassSwitcher', () => ({ default: () => <div data-testid="class-switcher" /> }));
vi.mock('../panel/StudentsPanel', () => ({ default: () => <div data-testid="students-panel" /> }));

const STUDENT = {
  id: 11,
  name: '小明',
  email: null,
  username: 'student1',
  joined_at: '2026-10-11T00:00:00Z',
} as unknown as ClassroomDetailResponse['students'][number];

const withStudents: ClassroomDetailResponse = {
  id: 9,
  name: '模擬班',
  school_id: 1,
  teacher_id: 1,
  grade: 5,
  is_active: true,
  created_at: '2026-10-11T00:00:00Z',
  student_count: 1,
  pk_human: false,
  league: false,
  live_quiz: false,
  students: [STUDENT],
};

const empty: ClassroomDetailResponse = { ...withStudents, student_count: 0, students: [] };

const LocationProbe: React.FC = () => {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
};

function renderAt(url: string, classroom: ClassroomDetailResponse) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route
          path="/teacher/classroom/:id"
          element={<ClassroomDetail classroomId={9} onBack={vi.fn()} initialClassroom={classroom} />}
        />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ClassroomDetail — two nav layers, not four (#4140)', () => {
  it('has no persistent class column at any width', () => {
    const { container } = renderAt('/teacher/classroom/9', withStudents);
    expect(container.querySelector('aside')).toBeNull();
  });

  it('shows the class switcher (page title) without hiding it at any breakpoint', () => {
    renderAt('/teacher/classroom/9', withStudents);
    let el: HTMLElement | null = screen.getByTestId('class-switcher');
    while (el) {
      expect(el.className ?? '').not.toMatch(/\b(sm|md|lg|xl|2xl):hidden\b/);
      el = el.parentElement;
    }
  });

  it('lists the tabs as 指派任務 / 班級數據 / 班級設定 — no 跨班賽季', () => {
    renderAt('/teacher/classroom/9', withStudents);
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs).toEqual(['指派任務', '班級數據', '班級設定']);
  });

  it('opens on 指派任務 by default', () => {
    renderAt('/teacher/classroom/9', withStudents);
    expect(screen.getByRole('tab', { name: '指派任務' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('assignments-panel')).toBeInTheDocument();
  });

  it('opens a class with no students on 班級設定, where students are added', () => {
    renderAt('/teacher/classroom/9', empty);
    expect(screen.getByRole('tab', { name: '班級設定' })).toHaveAttribute('aria-selected', 'true');
  });

  it('still honours an explicit ?tab= over the default', () => {
    renderAt('/teacher/classroom/9?tab=data', withStudents);
    expect(screen.getByRole('tab', { name: '班級數據' })).toHaveAttribute('aria-selected', 'true');
  });

  it('sends old ?tab=league links to the 跨班賽季 page with this class selected', () => {
    renderAt('/teacher/classroom/9?tab=league', withStudents);
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/league?classroom=9');
  });
});
