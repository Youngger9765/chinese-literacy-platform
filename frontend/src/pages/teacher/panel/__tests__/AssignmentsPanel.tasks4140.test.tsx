/**
 * #4140: the class's 指派任務 tab — one 「指派任務」 button (the shared dialog,
 * this class ticked) instead of 建立任務 + 管理任務 opening the same nested
 * panel; a task opens its result page; on a phone a task list replaces the
 * matrix.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render as rtlRender, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));

const listTeacherAssignments = vi.fn();
vi.mock('../../../../services/teacherApi', async (orig) => ({
  ...(await orig<typeof import('../../../../services/teacherApi')>()),
  listTeacherAssignments: (...a: unknown[]) => listTeacherAssignments(...a),
  getAssignmentMatrix: vi.fn(async () => ({
    students: [{ id: 1, name: '小明', account: 's1' }],
    assignments: [
      { id: 7, title: '贏得喝采的輸家', due_date: null },
      { id: 8, title: '古詩兩首', due_date: '2020-01-01T00:00:00Z' },
    ],
    cells: [
      { student_id: 1, assignment_id: 7, state: 'completed', score: 90, current_step: null },
      { student_id: 1, assignment_id: 8, state: 'not_started', score: null, current_step: null },
    ],
  })),
}));

const dialogProps = vi.fn();
vi.mock('../../assign/AssignTaskDialog', () => ({
  default: (props: { open: boolean; initialClassroomIds?: number[] }) => {
    dialogProps(props);
    return props.open ? <div data-testid="assign-dialog">{JSON.stringify(props.initialClassroomIds)}</div> : null;
  },
}));
vi.mock('../TaskResultPanel', () => ({
  default: ({ assignmentId, onBack, backLabel }: { assignmentId: number; onBack: () => void; backLabel?: string }) => (
    <div data-testid="task-result">
      {assignmentId}
      <button type="button" onClick={onBack}>{backLabel ?? '← 回班級任務總表'}</button>
    </div>
  ),
}));
vi.mock('../AssignmentMatrixGrid', async (orig) => ({
  ...(await orig<typeof import('../AssignmentMatrixGrid')>()),
  default: () => <div data-testid="matrix" />,
}));

import AssignmentsPanel from '../AssignmentsPanel';

const LocationProbe: React.FC = () => {
  const l = useLocation();
  return <div data-testid="location">{l.pathname + l.search}</div>;
};

const render = (ui: React.ReactElement, url = '/teacher/classroom/3?tab=assignments') =>
  rtlRender(<MemoryRouter initialEntries={[url]}>{ui}<LocationProbe /></MemoryRouter>);

const task = (id: number, classroom_id: number, is_active: boolean) => ({ id, classroom_id, is_active });

describe('AssignmentsPanel (#4140)', () => {
  beforeEach(() => {
    dialogProps.mockReset();
    listTeacherAssignments.mockReset().mockResolvedValue({ items: [], total: 0 });
  });

  it('has one 指派任務 button and no 管理任務 / 建立任務', async () => {
    render(<AssignmentsPanel classroomId={3} selectedAssignmentId={null} onSelectAssignment={vi.fn()} onOpenStudent={vi.fn()} />);
    expect(await screen.findByRole('button', { name: '指派任務' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '管理任務' })).toBeNull();
    expect(screen.queryByRole('button', { name: /建立任務/ })).toBeNull();
  });

  it('opens the shared dialog with this class ticked', async () => {
    render(<AssignmentsPanel classroomId={3} selectedAssignmentId={null} onSelectAssignment={vi.fn()} onOpenStudent={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '指派任務' }));
    expect(screen.getByTestId('assign-dialog')).toHaveTextContent('[3]');
  });

  it('shows the matrix, plus a task list for phones that opens a task', async () => {
    const onSelect = vi.fn();
    render(<AssignmentsPanel classroomId={3} selectedAssignmentId={null} onSelectAssignment={onSelect} onOpenStudent={vi.fn()} />);
    expect(await screen.findByTestId('matrix')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: '任務列表' });
    expect(list).toHaveTextContent('已交 1 / 1');
    expect(list).toHaveTextContent('逾期未交 1');
    fireEvent.click(screen.getByRole('button', { name: /古詩兩首/ }));
    expect(onSelect).toHaveBeenCalledWith(8);
  });

  it('renders the task result page for a selected task', () => {
    render(<AssignmentsPanel classroomId={3} selectedAssignmentId={7} onSelectAssignment={vi.fn()} onOpenStudent={vi.fn()} />);
    expect(screen.getByTestId('task-result')).toHaveTextContent('7');
  });

  it('links to this class\'s closed tasks — 所有任務 filtered to this class and 已關閉', async () => {
    listTeacherAssignments.mockResolvedValue({
      items: [task(1, 3, false), task(2, 3, false), task(3, 3, true), task(4, 5, false)], total: 4,
    });
    render(<AssignmentsPanel classroomId={3} selectedAssignmentId={null} onSelectAssignment={vi.fn()} onOpenStudent={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '已關閉的任務 2 份 →' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/assignments?classroom=3&status=closed');
  });

  it('has no closed-tasks link when the class has none', async () => {
    listTeacherAssignments.mockResolvedValue({ items: [task(3, 3, true), task(4, 5, false)], total: 2 });
    render(<AssignmentsPanel classroomId={3} selectedAssignmentId={null} onSelectAssignment={vi.fn()} onOpenStudent={vi.fn()} />);
    await screen.findByTestId('matrix');
    await Promise.resolve();
    expect(screen.queryByRole('button', { name: /已關閉的任務/ })).toBeNull();
  });

  it('a task opened from 所有任務 goes back to the same filters', () => {
    render(
      <AssignmentsPanel classroomId={3} selectedAssignmentId={7} onSelectAssignment={vi.fn()} onOpenStudent={vi.fn()} />,
      '/teacher/classroom/3?tab=assignments&assignment=7&from=all&back=classroom%3D3%26status%3Dclosed',
    );
    fireEvent.click(screen.getByRole('button', { name: '← 回所有任務' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/assignments?classroom=3&status=closed');
  });
});
