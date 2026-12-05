/**
 * #4140: the task result page answers, top to bottom, 誰還沒交 → 哪一大題全班弱
 * → each student with a 「批閱」 button straight to their work; managing the
 * task (edit, close / reopen, delete, CSV) is in its header.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { AssignmentDetailResponse } from '../../../../services/assignmentApi';

const getAssignmentDetail = vi.fn();
const updateAssignment = vi.fn();
const deleteAssignment = vi.fn();

vi.mock('../../../../contexts/AuthContext', () => ({
  useAuth: () => ({ token: 'test-token', user: { id: 1 } }),
}));

vi.mock('../../../../services/assignmentApi', async (orig) => ({
  ...(await orig<typeof import('../../../../services/assignmentApi')>()),
  getAssignmentDetail: (...a: unknown[]) => getAssignmentDetail(...a),
  updateAssignment: (...a: unknown[]) => updateAssignment(...a),
  deleteAssignment: (...a: unknown[]) => deleteAssignment(...a),
}));

const getAssignmentItemStats = vi.fn();
vi.mock('../../../../services/teacherApi', async (orig) => ({
  ...(await orig<typeof import('../../../../services/teacherApi')>()),
  getAssignmentItemStats: (...a: unknown[]) => getAssignmentItemStats(...a),
}));
const STATS = { assignment_id: 7, submitted_count: 1, assigned_count: 3, items: [] };

vi.mock('../AssignmentItemStats', () => ({ default: () => <div data-testid="item-stats" /> }));
vi.mock('../../AssignmentDetailPanel', () => ({ default: () => <div data-testid="grading-panel" /> }));

import TaskResultPanel from '../TaskResultPanel';

const attempt = (over: Record<string, unknown>) => ({
  id: 1, attempt_number: 1, status: 'pending', submitted_at: null, score: null,
  reading_accuracy: null, reading_cpm: null, reading_error_chars: [], teacher_feedback: null,
  session_id: null, required_step_count: 0, completed_step_count: 0, missing_step_ids: [],
  marked_complete_by_teacher: false, ...over,
});

function detail(over: Partial<AssignmentDetailResponse> = {}): AssignmentDetailResponse {
  return {
    id: 7, classroom_id: 3, story_id: '1', text_id: null, story_title: '贏得喝采的輸家', title: null,
    description: null, assignment_type: 'reading', due_date: null, is_active: true,
    created_at: '2026-11-01T00:00:00Z', assigned_student_count: 3, submitted_student_count: 1,
    total_attempts: 2, submission_count: 3, completed_count: 1, skip_completed_steps: false,
    submissions: [],
    submissions_by_student: [
      { student_id: 101, student_name: '小明', latest_status: 'graded', latest_score: 88, latest_attempt_number: 1,
        attempts: [attempt({ status: 'graded', score: 88, session_id: 501 })] },
      { student_id: 102, student_name: '小華', latest_status: 'in_progress', latest_score: null, latest_attempt_number: 1,
        attempts: [attempt({ status: 'in_progress', session_id: 502 })] },
      { student_id: 103, student_name: '小美', latest_status: 'pending', latest_score: null, latest_attempt_number: 1,
        attempts: [attempt({})] },
    ],
    ...over,
  } as AssignmentDetailResponse;
}

const LocationProbe: React.FC = () => <div data-testid="location">{useLocation().pathname}</div>;

function renderPanel(onChanged = vi.fn(), onBack = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/teacher/classroom/3']}>
      <Routes>
        <Route path="/teacher/classroom/3" element={<TaskResultPanel assignmentId={7} onBack={onBack} onChanged={onChanged} />} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return { onChanged, onBack };
}

describe('TaskResultPanel (#4140)', () => {
  beforeEach(() => {
    getAssignmentDetail.mockReset().mockResolvedValue(detail());
    getAssignmentItemStats.mockReset().mockResolvedValue(STATS);
    updateAssignment.mockReset().mockResolvedValue({});
    deleteAssignment.mockReset().mockResolvedValue(undefined);
  });

  it('lists who has not handed in first, in progress marked', async () => {
    renderPanel();
    const notDone = (await screen.findByRole('heading', { name: /還沒交/ })).closest('section')!;
    expect(within(notDone).getByText('2 人')).toBeInTheDocument();
    expect(within(notDone).getByText(/小華/)).toHaveTextContent('（進行中）');
    expect(within(notDone).getByText('小美')).toBeInTheDocument();
    expect(within(notDone).queryByText('小明')).toBeNull();
  });

  it('calls them 逾期未交 once the due date has passed', async () => {
    getAssignmentDetail.mockResolvedValue(detail({ due_date: '2020-01-01T00:00:00Z' }));
    renderPanel();
    expect(await screen.findByRole('heading', { name: /逾期未交/ })).toBeInTheDocument();
  });

  it('shows the per-part class stats once someone has handed in', async () => {
    renderPanel();
    expect(await screen.findByTestId('item-stats')).toBeInTheDocument();
  });

  it('opens a student\'s work from 批閱, and disables it before they start', async () => {
    renderPanel();
    expect(await screen.findByRole('button', { name: '批閱 小美' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '批閱 小明' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/students/101/sessions/501/report');
  });

  it('closes and reopens the task from its header', async () => {
    const { onChanged } = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: '關閉任務' }));
    await waitFor(() => expect(updateAssignment).toHaveBeenCalledWith('test-token', 7, { is_active: false }));
    expect(onChanged).toHaveBeenCalled();
  });

  it('asks before deleting, then goes back', async () => {
    const { onBack } = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: '刪除' }));
    expect(deleteAssignment).not.toHaveBeenCalled();
    expect(screen.getByText(/學生的作答紀錄會一併移除/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: '刪除' }).at(-1)!);
    await waitFor(() => expect(deleteAssignment).toHaveBeenCalledWith('test-token', 7));
    expect(onBack).toHaveBeenCalled();
  });

  it('keeps scoring / comments (the old 管理任務 panel) at the bottom', async () => {
    renderPanel();
    expect(await screen.findByText('評分、評語與標記完成')).toBeInTheDocument();
  });

  it('works for a closed task too', async () => {
    getAssignmentDetail.mockResolvedValue(detail({ is_active: false }));
    renderPanel();
    expect(await screen.findByText('已關閉')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新開放' })).toBeInTheDocument();
  });

  describe('這份任務全班常錯字', () => {
    it('lists the characters the most students misread, with how many', async () => {
      getAssignmentItemStats.mockResolvedValue({
        ...STATS, reading_count: 1,
        common_error_chars: [{ char: '喝', student_count: 1 }, { char: '采', student_count: 1 }],
      });
      renderPanel();
      const block = await screen.findByRole('region', { name: '這份任務全班常錯字' });
      expect(block).toHaveTextContent('1 位已交學生的朗讀裡，最多人唸錯的字');
      expect(within(block).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['喝1 人', '采1 人']);
    });

    it('says so when everyone who read got every character right', async () => {
      getAssignmentItemStats.mockResolvedValue({ ...STATS, reading_count: 1, common_error_chars: [] });
      renderPanel();
      expect(await screen.findByText('已交的學生朗讀時都沒有唸錯字')).toBeInTheDocument();
    });

    it('is not shown for a task nobody read aloud in (or an older backend)', async () => {
      renderPanel();
      await screen.findByTestId('item-stats');
      expect(screen.queryByRole('region', { name: '這份任務全班常錯字' })).toBeNull();
    });

    it('is not shown before anyone has handed in', async () => {
      getAssignmentDetail.mockResolvedValue(detail({
        submissions_by_student: [
          { student_id: 103, student_name: '小美', latest_status: 'pending', latest_score: null, latest_attempt_number: 1,
            attempts: [attempt({})] },
        ],
      }));
      getAssignmentItemStats.mockResolvedValue({ ...STATS, reading_count: 1, common_error_chars: [{ char: '喝', student_count: 1 }] });
      renderPanel();
      await screen.findByText(/還沒有人交/);
      expect(screen.queryByRole('region', { name: '這份任務全班常錯字' })).toBeNull();
    });
  });
});
