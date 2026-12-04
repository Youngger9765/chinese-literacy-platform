/**
 * 指派任務分頁 (#3367，#3376 簡化，#4140 重排)
 *
 * 一張總表就好（Young 2026-10-10：介面請簡單）：學生 × 老師出的任務。
 *   - 點任務名稱 → 任務結果頁（誰沒交 → 哪一大題全班弱 → 每位學生「批閱」）
 *   - 點學生 → 這位學生的頁面
 *
 * #4140: the old 「建立任務」 and 「管理任務」 buttons opened the same
 * collapsible panel (four nested headings deep). Now:
 *   - one 「＋ 指派任務」 button → the shared AssignTaskDialog (this class ticked)
 *   - managing a task (rename, due date, close, delete, scoring) → its result page
 *   - 自學課文庫 (the class's self-study shelf) → 課文庫 (/teacher/library)
 * On a phone the student × task matrix is replaced by a list of tasks — pick a
 * task, then see its students (the matrix does not fit 390px).
 *
 * The matrix only has the tasks still open. Closed ones (the old page's 已停用
 * tab) are one link away: 「已關閉的任務 N 份」 opens 所有任務 filtered to this
 * class and 已關閉, where each still opens its result page.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import { AssignmentMatrixResponse, getAssignmentMatrix, listTeacherAssignments } from '../../../services/teacherApi';
import { allTasksBackSearch } from '../allTasksFilters';
import AssignTaskDialog from '../assign/AssignTaskDialog';
import AssignmentMatrixGrid, { MatrixLegend, assignmentCounts, distinctTitles, isOverdue } from './AssignmentMatrixGrid';
import TaskResultPanel from './TaskResultPanel';

interface AssignmentsPanelProps {
  classroomId: number;
  selectedAssignmentId: number | null;
  onSelectAssignment: (id: number | null) => void;
  onOpenStudent: (studentId: number) => void;
}

/** Phone layout: one row per task; tapping it opens the task result page. */
function TaskList({
  matrix,
  onOpenAssignment,
}: {
  matrix: AssignmentMatrixResponse;
  onOpenAssignment: (id: number) => void;
}) {
  const titles = distinctTitles(matrix.assignments);
  return (
    <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200" aria-label="任務列表">
      {[...matrix.assignments].reverse().map((a) => {
        const overdue = isOverdue(a.due_date);
        const n = assignmentCounts(matrix.cells, a.id, overdue);
        const assigned = n.submitted + n.inProgress + n.notStarted + n.overdue;
        return (
          <li key={a.id}>
            <button
              type="button"
              onClick={() => onOpenAssignment(a.id)}
              className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-gray-50 cursor-pointer"
            >
              <span className="min-w-0">
                <span className="block font-semibold text-gray-900 wrap-break-word">{titles.get(a.id) ?? '任務'}</span>
                <span className="block text-xs text-gray-500 mt-0.5">
                  {a.due_date ? `截止 ${new Date(a.due_date).toLocaleDateString('zh-TW')}` : '無期限'}
                  {n.overdue > 0 && <span className="ml-2 text-red-700">逾期未交 {n.overdue}</span>}
                </span>
              </span>
              <span className="shrink-0 text-sm font-semibold text-gray-700 tabular-nums">
                已交 {n.submitted} / {assigned}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const AssignmentsPanel: React.FC<AssignmentsPanelProps> = ({ classroomId, selectedAssignmentId, onSelectAssignment, onOpenStudent }) => {
  const { token } = useAuth();
  const navigate = useNavigate();
  // A task opened from 所有任務 (?from=all) goes back there, not to this class's matrix.
  const [searchParams] = useSearchParams();
  const fromAllTasks = searchParams.get('from') === 'all';
  const [matrix, setMatrix] = useState<AssignmentMatrixResponse | null>(null);
  const [error, setError] = useState('');
  const [isAssignOpen, setIsAssignOpen] = useState(false);
  const [closedCount, setClosedCount] = useState(0);

  const load = useCallback(async () => {
    if (!token) return;
    setError('');
    // Only for the 「已關閉的任務」 link — if it fails, the link just stays hidden.
    listTeacherAssignments(token)
      .then((r) => setClosedCount(r.items.filter((it) => it.classroom_id === classroomId && !it.is_active).length))
      .catch(() => setClosedCount(0));
    try {
      setMatrix(await getAssignmentMatrix(token, classroomId));
    } catch {
      setError('無法載入班級任務總表');
    }
  }, [token, classroomId]);

  useEffect(() => {
    load();
  }, [load]);

  if (selectedAssignmentId !== null) {
    return (
      <div className="p-5">
        <TaskResultPanel
          assignmentId={selectedAssignmentId}
          onBack={() => (
            fromAllTasks
              ? navigate(`/teacher/assignments${allTasksBackSearch(searchParams.get('back'))}`)
              : onSelectAssignment(null)
          )}
          backLabel={fromAllTasks ? '← 回所有任務' : undefined}
          onChanged={load}
        />
      </div>
    );
  }

  const hasTasks = matrix !== null && matrix.assignments.length > 0;

  return (
    <div className="p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Issue #3989: Junyi's assign button is blue (#4990E2 family), not the app's indigo. */}
        <button
          type="button"
          onClick={() => setIsAssignOpen(true)}
          className="inline-flex items-center gap-2 h-11 px-5 rounded-lg bg-[#2A73C2] hover:bg-[#2668B0] text-white text-base font-semibold transition-colors cursor-pointer"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.5v15m7.5-7.5h-15" />
          </svg>
          指派任務
        </button>
        {hasTasks && (
          <div className="hidden md:block">
            <MatrixLegend />
          </div>
        )}
      </div>

      {error && <p className="text-red-600 text-sm">{error} <button className="underline" onClick={load}>重試</button></p>}
      {!matrix && !error && <div className="h-64 rounded-xl bg-gray-100 animate-pulse" />}
      {matrix && (
        <>
          <div className={hasTasks ? 'hidden md:block' : undefined}>
            <AssignmentMatrixGrid data={matrix} onOpenAssignment={onSelectAssignment} onOpenStudent={onOpenStudent} />
          </div>
          {hasTasks && (
            <div className="md:hidden">
              <TaskList matrix={matrix} onOpenAssignment={onSelectAssignment} />
            </div>
          )}
        </>
      )}

      {closedCount > 0 && (
        <button
          type="button"
          onClick={() => navigate(`/teacher/assignments?classroom=${classroomId}&status=closed`)}
          className="h-10 px-1 text-sm text-[#2A73C2] hover:underline cursor-pointer"
        >
          已關閉的任務 {closedCount} 份 →
        </button>
      )}

      <AssignTaskDialog
        open={isAssignOpen}
        onClose={() => setIsAssignOpen(false)}
        onCreated={load}
        initialClassroomIds={[classroomId]}
      />
    </div>
  );
};

export default AssignmentsPanel;
