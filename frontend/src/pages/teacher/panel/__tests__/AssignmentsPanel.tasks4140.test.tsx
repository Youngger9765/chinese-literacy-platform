/**
 * #4140: the class's 指派任務 tab — one 「指派任務」 button (the shared dialog,
 * this class ticked) instead of 建立任務 + 管理任務 opening the same nested
 * panel; a task opens its result page; on a phone a task list replaces the
 * matrix.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render as rtlRender, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));

vi.mock('../../../../services/teacherApi', async (orig) => ({
  ...(await orig<typeof import('../../../../services/teacherApi')>()),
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
  default: ({ assignmentId }: { assignmentId: number }) => <div data-testid="task-result">{assignmentId}</div>,
}));
vi.mock('../AssignmentMatrixGrid', async (orig) => ({
  ...(await orig<typeof import('../AssignmentMatrixGrid')>()),
  default: () => <div data-testid="matrix" />,
}));

import AssignmentsPanel from '../AssignmentsPanel';

const render = (ui: React.ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>);

describe('AssignmentsPanel (#4140)', () => {
  beforeEach(() => dialogProps.mockReset());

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
});
