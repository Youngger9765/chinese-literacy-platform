/**
 * 所有任務 — every task across the teacher's classes (route: /teacher/assignments).
 *
 * #4140: this page used to be 作業管理 — pick ONE class from a dropdown, then
 * see that class's task list (the same list the class page already had), and
 * it opened on the first class in the list, not the one the teacher came
 * from. Teachers often teach 4+ classes across grades, so it is now one list
 * of every task, filterable by class and status; a row opens that task's
 * result page inside its class. ?classroom=<id> (old links, and the class
 * page's 「已關閉的任務」 link) pre-filters; ?status= keeps the status filter,
 * so 「← 回所有任務」 from a task comes back to the same filtered list.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { TeacherAssignmentOverviewItem, listTeacherAssignments } from '../../services/teacherApi';
import { isPastDue } from '../../utils/dueDate';
import AssignTaskDialog from './assign/AssignTaskDialog';
import { STATUS_FILTERS, allTasksBackSearch, asStatusFilter, type StatusFilter, type TaskStatus } from './allTasksFilters';
import { compareClassNames } from './groupClassroomsByGrade';

export function taskStatus(item: Pick<TeacherAssignmentOverviewItem, 'is_active' | 'due_date'>, now = new Date()): TaskStatus {
  if (!item.is_active) return 'closed';
  return isPastDue(item.due_date, now) ? 'overdue' : 'open';
}

const STATUS_LABEL: Record<StatusFilter, string> = { open: '進行中', overdue: '已截止', closed: '已關閉', all: '全部' };
const STATUS_BADGE: Record<TaskStatus, string> = {
  open: 'bg-green-50 text-green-800 border border-green-200',
  overdue: 'bg-red-50 text-red-700 border border-red-200',
  closed: 'bg-gray-100 text-gray-600',
};

const TeacherAssignmentsPage: React.FC = () => {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const classroomParam = Number(searchParams.get('classroom')) || null;
  // null until the teacher picks one (or a link sets it): then the default below applies.
  const status = asStatusFilter(searchParams.get('status'));

  const [items, setItems] = useState<TeacherAssignmentOverviewItem[] | null>(null);
  const [error, setError] = useState('');
  const [isAssignOpen, setIsAssignOpen] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setError('');
    try {
      setItems((await listTeacherAssignments(token)).items);
    } catch {
      setError('無法載入任務列表');
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  // Class filter options: classes that have tasks, grouped by grade order.
  const classOptions = useMemo(() => {
    const seen = new Map<number, TeacherAssignmentOverviewItem>();
    for (const it of items ?? []) if (!seen.has(it.classroom_id)) seen.set(it.classroom_id, it);
    return [...seen.values()].sort(
      (a, b) => (a.grade ?? 99) - (b.grade ?? 99) || compareClassNames(a.classroom_name, b.classroom_name),
    );
  }, [items]);

  const inClass = useMemo(
    () => (items ?? []).filter((it) => classroomParam === null || it.classroom_id === classroomParam),
    [items, classroomParam],
  );
  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { open: 0, overdue: 0, closed: 0, all: inClass.length };
    for (const it of inClass) c[taskStatus(it)] += 1;
    return c;
  }, [inClass]);

  // Default to what is running now; if nothing is, show everything.
  const activeStatus: StatusFilter = status ?? (counts.open > 0 ? 'open' : 'all');
  const visible = inClass.filter((it) => activeStatus === 'all' || taskStatus(it) === activeStatus);

  const setClassroom = (id: number | null) => {
    const next = new URLSearchParams(searchParams);
    if (id === null) next.delete('classroom');
    else next.set('classroom', String(id));
    setSearchParams(next, { replace: true });
  };

  const setStatus = (s: StatusFilter) => {
    const next = new URLSearchParams(searchParams);
    next.set('status', s);
    setSearchParams(next, { replace: true });
  };

  const openTask = (it: TeacherAssignmentOverviewItem) => {
    const back = allTasksBackSearch(searchParams.toString());
    navigate(
      `/teacher/classroom/${it.classroom_id}?tab=assignments&assignment=${it.id}&from=all`
        + (back ? `&back=${encodeURIComponent(back.slice(1))}` : ''),
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 sm:p-8">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold text-gray-900">所有任務</h1>
          <button
            type="button"
            onClick={() => setIsAssignOpen(true)}
            className="inline-flex items-center gap-2 h-11 px-5 rounded-lg bg-[#2A73C2] hover:bg-[#2668B0] text-white font-semibold cursor-pointer"
          >
            ＋ 指派任務
          </button>
        </div>

        {items !== null && items.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-gray-600">
              班級
              <select
                value={classroomParam ?? ''}
                onChange={(e) => setClassroom(e.target.value ? Number(e.target.value) : null)}
                className="h-10 rounded-lg border border-gray-300 px-3 text-gray-900 bg-white"
              >
                <option value="">全部班級</option>
                {classOptions.map((c) => (
                  <option key={c.classroom_id} value={c.classroom_id}>
                    {c.classroom_name}
                    {c.grade != null ? `（${c.grade} 年級）` : ''}
                    {!c.classroom_active ? '（已停用）' : ''}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="任務狀態">
              {STATUS_FILTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={activeStatus === s}
                  onClick={() => setStatus(s)}
                  className={`h-9 px-3 rounded-full text-sm cursor-pointer ${
                    activeStatus === s ? 'bg-gray-900 text-white' : 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {STATUS_LABEL[s]} {counts[s]}
                </button>
              ))}
            </div>
          </div>
        )}

        {error && (
          <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
            {error} <button type="button" onClick={load} className="underline cursor-pointer">重試</button>
          </p>
        )}

        {items === null && !error && (
          <div className="space-y-2" aria-label="載入中">
            {[0, 1, 2].map((i) => <div key={i} className="h-16 rounded-xl bg-gray-100 animate-pulse" />)}
          </div>
        )}

        {items !== null && items.length === 0 && (
          <div className="bg-white rounded-2xl shadow-card p-8 text-center">
            <p className="text-gray-700 font-medium">還沒有任務</p>
            <p className="text-sm text-gray-500 mt-1">按「＋ 指派任務」選一課派給你的班級</p>
          </div>
        )}

        {items !== null && items.length > 0 && visible.length === 0 && (
          <p className="text-sm text-gray-500 py-6 text-center">這個條件下沒有任務</p>
        )}

        {visible.length > 0 && (
          <ul className="bg-white rounded-2xl shadow-card divide-y divide-gray-100" aria-label="任務列表">
            {visible.map((it) => {
              const st = taskStatus(it);
              return (
                <li key={it.id}>
                  <button
                    type="button"
                    onClick={() => openTask(it)}
                    className="w-full grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_9rem_7rem_auto] items-center gap-x-4 gap-y-1 px-5 py-3.5 text-left hover:bg-gray-50 cursor-pointer"
                  >
                    <span className="min-w-0">
                      <span className="block font-semibold text-gray-900 wrap-break-word">{it.title}</span>
                      <span className="block text-xs text-gray-500 mt-0.5 sm:hidden">
                        {it.classroom_name} · {it.due_date ? `截止 ${new Date(it.due_date).toLocaleDateString('zh-TW')}` : '無期限'}
                      </span>
                    </span>
                    <span className="hidden sm:block text-sm text-gray-700 truncate">{it.classroom_name}</span>
                    <span className="hidden sm:block text-sm text-gray-500">
                      {it.due_date ? new Date(it.due_date).toLocaleDateString('zh-TW') : '無期限'}
                    </span>
                    <span className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:justify-end sm:gap-2">
                      <span className="text-sm font-semibold text-gray-800 tabular-nums whitespace-nowrap">
                        已交 {it.submitted_count} / {it.assigned_count}
                      </span>
                      {st !== 'open' && (
                        <span className={`text-xs px-2 py-0.5 rounded-md whitespace-nowrap ${STATUS_BADGE[st]}`}>{STATUS_LABEL[st]}</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <AssignTaskDialog
        open={isAssignOpen}
        onClose={() => setIsAssignOpen(false)}
        onCreated={load}
        initialClassroomIds={classroomParam !== null ? [classroomParam] : undefined}
      />
    </div>
  );
};

export default TeacherAssignmentsPage;
