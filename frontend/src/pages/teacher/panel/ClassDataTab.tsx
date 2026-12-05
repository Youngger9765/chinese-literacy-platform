/**
 * 班級數據 tab (#4140).
 *
 * Used to be a second nav layer of six sub-pages (今日總覽 / 學生總表 / 早期介入 /
 * 錯字熱力圖 / 學習分析 / 詳細學習紀錄) — the fourth nav layer teachers could not
 * read. Now it is the class's student roster, and a student opens on their own
 * page (?student=<id>). Where the old sub-pages went:
 *   - 今日總覽: 待交 → 首頁 class cards / 指派任務; 課堂即時 → 上課工具
 *   - 學生總表 / 早期介入 → the roster (需要關注 filter) and the student page
 *   - 詳細學習紀錄 → the student page (學習歷程, 推薦練習, 留言, 標籤)
 *   - 錯字熱力圖 / 學習分析 (class-level) → not kept in v1 (flow O1)
 * Old ?view= links still land here; ?view=at-risk opens on 需要關注.
 */
import React from 'react';
import StudentRoster from './roster/StudentRoster';
import StudentPage from './roster/StudentPage';
import type { RosterFilter } from './roster/rosterModel';

/** Legacy 班級數據 sub-page keys — still accepted in old links. */
export type DataView = 'today' | 'students' | 'at-risk' | 'error-heatmap' | 'analytics' | 'learning';

interface ClassDataTabProps {
  classroomId: number;
  selectedStudentId: number | null;
  onSelectStudent: (id: number | null) => void;
  /** A legacy ?view= value; only 'at-risk' still means something (需要關注). */
  initialView?: string;
  /** Empty class: go where students are added (班級設定). */
  onAddStudents?: () => void;
}

const ClassDataTab: React.FC<ClassDataTabProps> = ({
  classroomId,
  selectedStudentId,
  onSelectStudent,
  initialView,
  onAddStudents,
}) => {
  if (selectedStudentId !== null) {
    return (
      <StudentPage
        key={selectedStudentId}
        classroomId={classroomId}
        studentId={selectedStudentId}
        onBack={() => onSelectStudent(null)}
      />
    );
  }
  const initialFilter: RosterFilter = initialView === 'at-risk' ? 'attention' : 'all';
  return (
    <StudentRoster
      classroomId={classroomId}
      onSelectStudent={onSelectStudent}
      onAddStudents={onAddStudents}
      initialFilter={initialFilter}
    />
  );
};

export type { ClassDataTabProps };
export default ClassDataTab;
