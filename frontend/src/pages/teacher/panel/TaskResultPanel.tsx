/**
 * 任務結果頁 — #4140 (replaces AssignmentsPanel's AssignmentDrilldown).
 *
 * What a teacher asks first about one task, top to bottom
 * (private/teacher-ux/teacher-flow.md §5 任務結果頁):
 *   1. 誰還沒交 / 逾期
 *   2. 哪一大題全班最弱 (AssignmentItemStats — weakest highlighted), and the
 *      characters the most students misread in this task (這份任務全班常錯字)
 *   3. every student with a 「批閱」 button that opens their work
 * Managing the task (rename, due date, close / reopen, delete, CSV) lives in
 * this page's header, and scoring / comments / 標記完成 (AssignmentDetailPanel)
 * at its bottom — both used to sit in a separate 管理任務 panel.
 *
 * Built on GET /assignments/{id} (not the matrix) so closed tasks, which the
 * active-only matrix leaves out, open here too from 所有任務.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import {
  AssignmentApiError,
  AssignmentDetailResponse,
  StudentAttemptGroup,
  deleteAssignment,
  getAssignmentDetail,
  updateAssignment,
} from '../../../services/assignmentApi';
import { AssignmentItemStatsResponse, getAssignmentItemStats } from '../../../services/teacherApi';
import { isPastDue } from '../../../utils/dueDate';
import AssignmentDetailPanel from '../AssignmentDetailPanel';
import { AssignmentInlineEdit } from '../components/AssignmentInlineEdit';
import AssignmentItemStats from './AssignmentItemStats';
import ErrorCharList from './ErrorCharList';
import { TaskResultRow, downloadAssignmentCsv, taskResultCsv } from './assignmentCsv';

interface TaskResultPanelProps {
  assignmentId: number;
  onBack: () => void;
  /** Title, due date, open/closed or the task itself changed — refresh lists. */
  onChanged?: () => void;
  backLabel?: string;
}

const DONE = new Set(['submitted', 'graded']);

type RowState = 'done' | 'in_progress' | 'not_started' | 'overdue';

interface StudentRow extends TaskResultRow {
  studentId: number;
  state: RowState;
  sessionId: number | null;
}

function toRow(group: StudentAttemptGroup, overdue: boolean): StudentRow {
  const latest = group.attempts[0];
  const done = DONE.has(group.latest_status);
  const state: RowState = done
    ? 'done'
    : overdue
      ? 'overdue'
      : group.latest_status === 'in_progress'
        ? 'in_progress'
        : 'not_started';
  const label = { done: '已交', in_progress: '進行中', not_started: '未開始', overdue: '逾期未交' }[state];
  // The newest attempt that has a session is the work to review.
  const sessionId = group.attempts.find((a) => a.session_id != null)?.session_id ?? null;
  return {
    studentId: group.student_id,
    name: group.student_name,
    label,
    state,
    score: done ? (latest?.score ?? group.latest_score) : null,
    sessionId,
  };
}

const badgeClass: Record<RowState, string> = {
  done: 'bg-green-100 text-green-800',
  in_progress: 'border border-dashed border-amber-400 text-amber-700',
  not_started: 'bg-gray-100 text-gray-600',
  overdue: 'bg-red-100 text-red-700',
};

const TaskResultPanel: React.FC<TaskResultPanelProps> = ({ assignmentId, onBack, onChanged, backLabel = '← 回班級任務總表' }) => {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<AssignmentDetailResponse | null>(null);
  const [stats, setStats] = useState<AssignmentItemStatsResponse | null>(null);
  const [error, setError] = useState('');
  const [statsError, setStatsError] = useState('');

  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState('');

  const load = useCallback(async () => {
    if (!token) return;
    setError('');
    try {
      setDetail(await getAssignmentDetail(token, assignmentId));
    } catch (err) {
      setError(err instanceof AssignmentApiError ? err.message : '無法載入這份任務');
    }
  }, [token, assignmentId]);

  useEffect(() => {
    setDetail(null);
    load();
  }, [load]);

  useEffect(() => {
    if (!token) return;
    setStats(null);
    setStatsError('');
    getAssignmentItemStats(token, assignmentId)
      .then(setStats)
      .catch(() => setStatsError('無法載入逐大題統計'));
  }, [token, assignmentId]);

  if (error) {
    return (
      <div className="space-y-3">
        <button type="button" onClick={onBack} className="text-sm text-gray-500 hover:text-gray-800 cursor-pointer">{backLabel}</button>
        <p className="text-red-600 text-sm">
          {error} <button type="button" className="underline cursor-pointer" onClick={load}>重試</button>
        </p>
      </div>
    );
  }

  if (!detail) {
    return <div className="h-64 rounded-xl bg-gray-100 animate-pulse" aria-label="載入中" />;
  }

  const title = detail.title || detail.story_title || '任務';
  const overdue = detail.is_active && isPastDue(detail.due_date);
  const rows = detail.submissions_by_student.map((g) => toRow(g, overdue));
  const notDone = rows.filter((r) => r.state !== 'done');
  const doneCount = rows.length - notDone.length;

  const startEdit = () => {
    setEditTitle(detail.title ?? '');
    setEditDescription(detail.description ?? '');
    setEditDueDate(detail.due_date ? new Date(detail.due_date).toISOString().slice(0, 10) : '');
    setEditError('');
    setIsEditing(true);
  };

  const saveEdit = async () => {
    if (!token) return;
    setIsSaving(true);
    setEditError('');
    try {
      await updateAssignment(token, assignmentId, {
        title: editTitle.trim() || undefined,
        description: editDescription.trim() || undefined,
        due_date: editDueDate || null,
      });
      setIsEditing(false);
      await load();
      onChanged?.();
    } catch (err) {
      setEditError(err instanceof AssignmentApiError ? err.message : '儲存失敗，請再試一次');
    } finally {
      setIsSaving(false);
    }
  };

  const toggleActive = async () => {
    if (!token) return;
    setActionError('');
    try {
      await updateAssignment(token, assignmentId, { is_active: !detail.is_active });
      await load();
      onChanged?.();
    } catch (err) {
      setActionError(err instanceof AssignmentApiError ? err.message : '更新失敗，請再試一次');
    }
  };

  const remove = async () => {
    if (!token) return;
    setActionError('');
    try {
      await deleteAssignment(token, assignmentId);
      onChanged?.();
      onBack();
    } catch (err) {
      setActionError(err instanceof AssignmentApiError ? err.message : '刪除失敗，請再試一次');
    }
  };

  const openReview = (row: StudentRow) => {
    if (row.sessionId == null) return;
    navigate(`/teacher/students/${row.studentId}/sessions/${row.sessionId}/report`);
  };

  const smallBtn = 'h-9 px-3 rounded-lg border border-gray-300 text-sm text-gray-700 hover:bg-gray-50 cursor-pointer whitespace-nowrap';

  return (
    <div className="space-y-6">
      <button type="button" onClick={onBack} className="text-sm text-gray-500 hover:text-gray-800 cursor-pointer">{backLabel}</button>

      {/* Header + management */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-xl font-bold text-gray-900 wrap-break-word">{title}</h3>
            <p className="text-sm text-gray-500 mt-1">
              {detail.due_date ? `截止 ${new Date(detail.due_date).toLocaleDateString('zh-TW')}` : '無期限'}
              {!detail.is_active && <span className="ml-2 px-2 py-0.5 rounded-sm bg-gray-100 text-gray-600">已關閉</span>}
              <span className="ml-2">{doneCount} / {rows.length} 人已交</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2" aria-label="管理這份任務">
            <button type="button" onClick={startEdit} className={smallBtn}>編輯</button>
            <button type="button" onClick={toggleActive} className={smallBtn}>
              {detail.is_active ? '關閉任務' : '重新開放'}
            </button>
            <button
              type="button"
              onClick={() => downloadAssignmentCsv(`${title}.csv`, taskResultCsv(rows))}
              className={smallBtn}
            >
              下載成績（CSV）
            </button>
            {confirmDelete ? (
              <span className="inline-flex items-center gap-2 text-sm">
                <span className="text-red-700">確定刪除？學生的作答紀錄會一併移除</span>
                <button type="button" onClick={remove} className="h-9 px-3 rounded-lg bg-red-600 text-white cursor-pointer">刪除</button>
                <button type="button" onClick={() => setConfirmDelete(false)} className={smallBtn}>取消</button>
              </span>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className={`${smallBtn} text-red-700`}>刪除</button>
            )}
          </div>
        </div>
        {actionError && <p className="text-sm text-red-700">{actionError}</p>}
        {isEditing && (
          <div className="rounded-xl border border-gray-200 p-3">
            <AssignmentInlineEdit
              editTitle={editTitle}
              setEditTitle={setEditTitle}
              editDescription={editDescription}
              setEditDescription={setEditDescription}
              editDueDate={editDueDate}
              setEditDueDate={setEditDueDate}
              editError={editError}
              isSavingEdit={isSaving}
              onCancel={() => setIsEditing(false)}
              onSave={saveEdit}
            />
          </div>
        )}
      </div>

      {/* 1. 誰還沒交 */}
      <section aria-labelledby="task-not-done" className="rounded-xl border border-gray-200 p-4">
        <h4 id="task-not-done" className="font-semibold text-gray-800">
          {notDone.length === 0 ? '繳交狀況' : overdue ? '逾期未交' : '還沒交'}
          {notDone.length > 0 && <span className="ml-2 text-gray-500 font-normal">{notDone.length} 人</span>}
        </h4>
        {notDone.length === 0 ? (
          <p className="mt-2 text-sm text-green-700">{rows.length === 0 ? '這份任務還沒有派給任何學生' : '全部都交了'}</p>
        ) : (
          <ul className="mt-2 flex flex-wrap gap-2">
            {notDone.map((r) => (
              <li key={r.studentId} className={`px-2.5 py-1 rounded-lg text-sm ${badgeClass[r.state]}`}>
                {r.name}
                {r.state === 'in_progress' && '（進行中）'}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 2. 逐大題 + 常錯字 */}
      <section aria-label="逐大題全班表現" className="space-y-4">
        {statsError && <p className="text-red-600 text-sm">{statsError}</p>}
        {stats ? (
          doneCount > 0 ? <AssignmentItemStats data={stats} /> : <p className="text-sm text-gray-500">還沒有人交，交了之後這裡會顯示全班哪一大題最弱</p>
        ) : (
          !statsError && <div className="h-32 rounded-xl bg-gray-100 animate-pulse" />
        )}
        {/* Only when someone who submitted has a reading result — a task without
            a reading step has nothing to say here. */}
        {stats && doneCount > 0 && (stats.reading_count ?? 0) > 0 && (
          <ErrorCharList
            title="這份任務全班常錯字"
            hint={`${stats.reading_count} 位已交學生的朗讀裡，最多人唸錯的字`}
            items={(stats.common_error_chars ?? []).map((c) => ({ char: c.char, note: `${c.student_count} 人` }))}
            emptyText="已交的學生朗讀時都沒有唸錯字"
          />
        )}
      </section>

      {/* 3. 每位學生 */}
      <section className="rounded-xl border border-gray-200" aria-labelledby="task-students">
        <h4 id="task-students" className="px-4 py-3 font-semibold text-gray-800 border-b border-gray-100">每位學生</h4>
        {rows.length === 0 ? (
          <p className="px-4 py-3 text-sm text-gray-500">還沒有學生</p>
        ) : (
          <ul>
            {rows.map((r) => (
              <li key={r.studentId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-gray-100 last:border-b-0">
                <span className="text-gray-900">{r.name}</span>
                <span className="flex items-center gap-3">
                  <span className={`px-2 py-0.5 rounded-md text-sm ${badgeClass[r.state]}`}>
                    {r.label}
                    {r.state === 'done' && r.score !== null && ` ${Math.round(r.score)} 分`}
                  </span>
                  <button
                    type="button"
                    onClick={() => openReview(r)}
                    disabled={r.sessionId == null}
                    aria-label={`批閱 ${r.name}`}
                    className="h-9 px-3 rounded-lg bg-[#11806F] hover:bg-[#0E7366] text-white text-sm font-medium cursor-pointer disabled:bg-gray-200 disabled:text-gray-500 disabled:cursor-not-allowed"
                  >
                    {r.sessionId == null ? '還沒作答' : '批閱'}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Assignment-level scoring, comments and 標記完成 (was under 管理任務). */}
      {rows.length > 0 && (
        <details className="rounded-xl border border-gray-200">
          <summary className="px-4 py-3 font-semibold text-gray-800 cursor-pointer select-none">評分、評語與標記完成</summary>
          <div className="border-t border-gray-100">
            <AssignmentDetailPanel assignmentId={assignmentId} detail={detail} isLoading={false} onGraded={() => load()} />
          </div>
        </details>
      )}
    </div>
  );
};

export default TaskResultPanel;
