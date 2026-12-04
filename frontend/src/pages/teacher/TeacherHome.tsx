/**
 * TeacherHome — the teacher's 首頁 (route: /teacher-home).
 *
 * #4140: teachers could not read the old menu — 首頁 showed stats and three
 * quick-action cards that all led to /teacher (班級管理), a second page that
 * listed the same classes again. 首頁 now IS the class list: the class cards
 * (grouped by grade, since teachers often teach several grades) and the
 * 建立班級 dialog, both from TeacherDashboard. /teacher redirects here.
 *
 * 「＋ 指派任務」 opens the shared dialog (pick lesson, then classes across
 * grades). A later phase adds the cross-class 待批閱 queue above the cards
 * (private/teacher-ux/teacher-flow.md §5 首頁).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { TeacherAssignmentOverviewItem, listTeacherAssignments } from '../../services/teacherApi';
import { isPastDue } from '../../utils/dueDate';
import AssignTaskDialog from './assign/AssignTaskDialog';
import TeacherDashboard from './TeacherDashboard';

/**
 * The task to show on each class card: the newest one still running (active,
 * not past due); if a class has none, its newest active past-due one (there
 * may still be students to chase). Closed tasks never show. The API lists
 * newest first.
 */
export function newestRunningTaskByClass(
  items: TeacherAssignmentOverviewItem[],
  now: Date = new Date(),
): Map<number, TeacherAssignmentOverviewItem> {
  const open = new Map<number, TeacherAssignmentOverviewItem>();
  const overdue = new Map<number, TeacherAssignmentOverviewItem>();
  for (const it of items) {
    if (!it.is_active) continue;
    const bucket = isPastDue(it.due_date, now) ? overdue : open;
    if (!bucket.has(it.classroom_id)) bucket.set(it.classroom_id, it);
  }
  for (const [classroomId, it] of overdue) if (!open.has(classroomId)) open.set(classroomId, it);
  return open;
}

/**
 * #1984: the greeting adds 「老師」 unless the name already ends with it —
 * 「李老師」, not 「李老師 老師」; 「王小明」 becomes 「王小明 老師」.
 */
export function teacherGreetingName(name: string): string {
  return name.endsWith('老師') ? name : `${name} 老師`;
}

const TeacherHome: React.FC = () => {
  const navigate = useNavigate();
  const { user, token } = useAuth();
  const name = user?.name?.trim();
  const [isAssignOpen, setIsAssignOpen] = useState(false);
  const [tasks, setTasks] = useState<TeacherAssignmentOverviewItem[]>([]);

  const loadTasks = useCallback(() => {
    if (!token) return;
    // The cards still work without it — a failed load just shows no task row.
    listTeacherAssignments(token)
      .then((r) => setTasks(r.items))
      .catch(() => setTasks([]));
  }, [token]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks]);

  const taskSummaries = useMemo(() => newestRunningTaskByClass(tasks), [tasks]);

  return (
    <>
      <TeacherDashboard
        heading={name ? `歡迎回來，${teacherGreetingName(name)}` : '首頁'}
        headerActions={
          <button
            type="button"
            onClick={() => setIsAssignOpen(true)}
            className="bg-[#2A73C2] hover:bg-[#2668B0] text-white px-5 py-2.5 rounded-lg font-medium text-sm transition-colors whitespace-nowrap cursor-pointer"
          >
            ＋ 指派任務
          </button>
        }
        taskSummaries={taskSummaries}
        onOpenTask={(classroomId, assignmentId) =>
          navigate(`/teacher/classroom/${classroomId}?tab=assignments&assignment=${assignmentId}`)
        }
        onSelectClassroom={(id, justCreated, createdStudents) =>
          navigate(`/teacher/classroom/${id}`, justCreated ? { state: { justCreated, createdStudents } } : undefined)
        }
      />
      <AssignTaskDialog open={isAssignOpen} onClose={() => setIsAssignOpen(false)} onCreated={loadTasks} />
    </>
  );
};

export default TeacherHome;
