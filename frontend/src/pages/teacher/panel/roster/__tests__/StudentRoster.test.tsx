/**
 * #4140: 班級數據 is one student roster, built for a real class (dozens of
 * students): compact rows, a table whose header stays put, search, filter
 * chips with counts, sorting — kept in the URL so coming back from a student
 * keeps the teacher's place.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

vi.mock('../../../../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));

const CLASS_SIZE = 32;
const students = Array.from({ length: CLASS_SIZE }, (_, i) => ({
  id: 100 + i,
  name: `學生${String(i + 1).padStart(2, '0')}`,
  email: '',
  enrolled_at: '',
  seat_number: CLASS_SIZE - i, // reversed on purpose: the roster must sort by seat
}));

const getClassroomDetail = vi.fn();
const getAtRiskStudents = vi.fn();
vi.mock('../../../../../services/classroomApi', async (orig) => ({
  ...(await orig<typeof import('../../../../../services/classroomApi')>()),
  getClassroomDetail: (...a: unknown[]) => getClassroomDetail(...a),
}));
vi.mock('../../../../../services/teacherApi', async (orig) => ({
  ...(await orig<typeof import('../../../../../services/teacherApi')>()),
  getAssignmentMatrix: vi.fn(async () => ({
    students: students.map((s) => ({ id: s.id, name: s.name, account: `acc${s.id}` })),
    assignments: [{ id: 1, title: '甲', due_date: '2020-01-01T00:00:00' }],
    cells: students.map((s, i) => ({
      student_id: s.id, assignment_id: 1, state: i < 5 ? 'not_started' : 'completed', score: i < 5 ? null : 80, current_step: null,
    })),
  })),
  getClassroomProgress: vi.fn(async () => students.map((s, i) => ({
    student_id: s.id, student_name: s.name, last_session_date: i < 3 ? null : new Date().toISOString(),
    last_text_title: null, total_sessions: i, tags: [],
  }))),
  getAtRiskStudents: (...a: unknown[]) => getAtRiskStudents(...a),
}));

import StudentRoster from '../StudentRoster';

const LocationProbe: React.FC = () => {
  const l = useLocation();
  return <div data-testid="location">{l.search}</div>;
};

function renderAt(url = '/c?tab=data', props: Partial<React.ComponentProps<typeof StudentRoster>> = {}) {
  const onSelectStudent = vi.fn();
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route
          path="/c"
          element={
            <>
              <StudentRoster classroomId={9} onSelectStudent={onSelectStudent} {...props} />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
  return { onSelectStudent };
}

const table = () => screen.getByRole('table', { name: '學生名單' });
const tableNames = () =>
  within(table()).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1].querySelector('button')!.textContent);

beforeEach(() => {
  getClassroomDetail.mockReset().mockResolvedValue({ id: 9, students });
  getAtRiskStudents.mockReset().mockResolvedValue([
    { student_id: 110, student_name: '學生11', risk_level: 'high', risk_factors: [], recommended_actions: [], confidence_score: 1, supporting_data: {} },
    { student_id: 111, student_name: '學生12', risk_level: 'medium', risk_factors: [], recommended_actions: [], confidence_score: 1, supporting_data: {} },
  ]);
});

describe('StudentRoster (#4140)', () => {
  it('lists the whole class sorted by seat, with a sticky header in its own scroll area', async () => {
    renderAt();
    await screen.findByRole('table', { name: '學生名單' });
    expect(within(table()).getAllByRole('row')).toHaveLength(CLASS_SIZE + 1);
    expect(tableNames()[0]).toBe('學生32'); // seat 1
    expect(table().querySelector('thead')!.className).toMatch(/\bsticky\b/);
    expect(table().parentElement!.className).toMatch(/overflow-auto/);
    expect(screen.getByText(`顯示 ${CLASS_SIZE} / ${CLASS_SIZE} 位`)).toBeInTheDocument();
  });

  it('counts each filter and narrows the list', async () => {
    renderAt();
    await screen.findByRole('table', { name: '學生名單' });
    expect(screen.getByRole('button', { name: '需要關注 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '有逾期未交 5' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '7 天以上沒練習 3' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '需要關注 2' }));
    expect(tableNames().sort()).toEqual(['學生11', '學生12']);
    expect(screen.getByTestId('location')).toHaveTextContent('rf=attention');
  });

  it('searches by name or seat number', async () => {
    renderAt();
    await screen.findByRole('table', { name: '學生名單' });
    fireEvent.change(screen.getByLabelText('搜尋學生'), { target: { value: '1 號' } });
    expect(tableNames()).toEqual(['學生32']);
    fireEvent.change(screen.getByLabelText('搜尋學生'), { target: { value: '學生0' } });
    expect(tableNames()).toHaveLength(9);
  });

  it('keeps sort and filter from the URL (coming back from a student)', async () => {
    renderAt('/c?tab=data&rf=overdue&rs=attention');
    await screen.findByRole('table', { name: '學生名單' });
    expect(screen.getByRole('button', { name: '有逾期未交 5' })).toHaveAttribute('aria-pressed', 'true');
    expect((screen.getByLabelText('排序') as HTMLSelectElement).value).toBe('attention');
    expect(tableNames()).toHaveLength(5);
  });

  it('opens a student from the row', async () => {
    const { onSelectStudent } = renderAt();
    await screen.findByRole('table', { name: '學生名單' });
    fireEvent.click(within(table()).getByRole('button', { name: '學生05' }));
    expect(onSelectStudent).toHaveBeenCalledWith(104);
  });

  it('old ?view=at-risk links open on 需要關注', async () => {
    renderAt('/c?tab=data', { initialFilter: 'attention' });
    await screen.findByRole('table', { name: '學生名單' });
    expect(tableNames()).toHaveLength(2);
  });

  it('still shows the roster when an optional source fails, and says so', async () => {
    getAtRiskStudents.mockRejectedValue(new Error('boom'));
    renderAt();
    await screen.findByRole('table', { name: '學生名單' });
    expect(within(table()).getAllByRole('row')).toHaveLength(CLASS_SIZE + 1);
    expect(await screen.findByText(/部分欄位沒有載入成功/)).toBeInTheDocument();
  });

  it('an empty class points to 班級設定', async () => {
    getClassroomDetail.mockResolvedValue({ id: 9, students: [] });
    const onAddStudents = vi.fn();
    renderAt('/c?tab=data', { onAddStudents });
    fireEvent.click(await screen.findByRole('button', { name: '到班級設定加學生' }));
    expect(onAddStudents).toHaveBeenCalled();
  });

  it('says when nothing matches and offers to clear', async () => {
    renderAt();
    await screen.findByRole('table', { name: '學生名單' });
    fireEvent.change(screen.getByLabelText('搜尋學生'), { target: { value: '不存在' } });
    fireEvent.click(screen.getByRole('button', { name: '清除篩選' }));
    expect(within(table()).getAllByRole('row')).toHaveLength(CLASS_SIZE + 1);
  });
});
