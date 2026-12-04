/**
 * 學生個人頁 — 班級數據 → a student (#4140; URL ?tab=data&student=<id>).
 *
 * Everything about one student that used to be spread over 班級數據's six
 * sub-pages, top to bottom (private/teacher-ux/teacher-flow.md §5):
 *   1. 需要關注 — the early-intervention reasons and suggested actions
 *      (was 早期介入, a separate class-wide list), then 常錯字 — characters
 *      this student misread in two or more lessons (was 跨課文分析)
 *   2. 任務紀錄, each task with 作答紀錄 (StudentDetail, was 學生總表)
 *   3. 學習歷程 — score trend and every session (self-practice included) with
 *      its report and dialogue (StudentExpandedPanel, was 詳細學習紀錄's
 *      expandable row)
 *   推薦練習／留言（AI 教學指示）／標籤 sit next to the name.
 * It composes the existing pieces and their hooks rather than re-implementing
 * them (useStudentProgress, useStudentRecommendations, TeacherInstructionPanel,
 * StudentTagManager, StudentDialogueModal).
 */
import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { getClassroomDetail } from '../../../../services/classroomApi';
import {
  getAtRiskStudents,
  getCrossTextAnalysis,
  type AtRiskStudent,
  type RepeatedErrorChar,
} from '../../../../services/teacherApi';
import StudentDialogueModal from '../../components/StudentDialogueModal';
import StudentExpandedPanel from '../../components/StudentExpandedPanel';
import StudentTagManager from '../../components/StudentTagManager';
import { tagColorClass } from '../../components/studentProgressUtils';
import { useStudentProgress } from '../../hooks/useStudentProgress';
import { useStudentRecommendations } from '../../hooks/useStudentRecommendations';
import TeacherInstructionPanel from '../../TeacherInstructionPanel';
import ErrorCharList from '../ErrorCharList';
import { StudentDetail } from '../StudentsPanel';
import { RISK_LABEL } from './rosterModel';

interface StudentPageProps {
  classroomId: number;
  studentId: number;
  onBack: () => void;
}

function AttentionBlock({ entry }: { entry: AtRiskStudent | null | undefined }) {
  if (entry === undefined) return null; // still loading or failed — say nothing rather than "all fine"
  if (entry === null || entry.risk_level === 'low') {
    return <p className="text-sm text-gray-500">目前沒有需要特別注意的地方</p>;
  }
  if (entry.risk_level === 'insufficient_data') {
    return <p className="text-sm text-gray-500">練習紀錄還太少，無法判斷是否需要關注</p>;
  }
  const high = entry.risk_level === 'high';
  return (
    <section
      aria-label="需要關注"
      className={`rounded-xl border p-4 space-y-2 ${high ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'}`}
    >
      <h4 className={`font-semibold ${high ? 'text-red-800' : 'text-amber-900'}`}>需要關注：{RISK_LABEL[entry.risk_level]}</h4>
      {entry.risk_factors.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-600">原因</p>
          <ul className="list-disc pl-5 text-sm text-gray-800">
            {entry.risk_factors.map((f) => <li key={f}>{f}</li>)}
          </ul>
        </div>
      )}
      {entry.recommended_actions.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-600">建議</p>
          <ul className="list-disc pl-5 text-sm text-gray-800">
            {entry.recommended_actions.map((a) => <li key={a}>{a}</li>)}
          </ul>
        </div>
      )}
    </section>
  );
}

const StudentPage: React.FC<StudentPageProps> = ({ classroomId, studentId, onBack }) => {
  const { token } = useAuth();
  const sp = useStudentProgress(classroomId);
  const { openRecommendations, loadingStudentId, error: previewError } = useStudentRecommendations();
  const [atRisk, setAtRisk] = useState<AtRiskStudent | null | undefined>(undefined);
  const [subtitle, setSubtitle] = useState<string | undefined>(undefined);
  // undefined = loading or failed: show nothing rather than "沒有常錯字".
  const [errorChars, setErrorChars] = useState<RepeatedErrorChar[] | undefined>(undefined);

  // Load this student's sessions and learning curve once. handleRowClick
  // toggles, so guard against StrictMode's double effect collapsing it again.
  const opened = useRef(false);
  const { handleRowClick } = sp;
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    handleRowClick(studentId);
  }, [handleRowClick, studentId]);

  useEffect(() => {
    if (!token) return;
    setAtRisk(undefined);
    getAtRiskStudents(token, classroomId)
      .then((list) => setAtRisk(list.find((s) => s.student_id === studentId) ?? null))
      .catch(() => setAtRisk(undefined));
    setErrorChars(undefined);
    getCrossTextAnalysis(token, classroomId)
      .then((d) => setErrorChars(d.student_patterns.find((p) => p.student_id === studentId)?.repeated_error_chars ?? []))
      .catch(() => setErrorChars(undefined));
    getClassroomDetail(token, classroomId)
      .then((d) => {
        const s = d.students.find((x) => x.id === studentId);
        if (s?.seat_number != null) setSubtitle(`${s.seat_number} 號`);
      })
      .catch(() => undefined);
  }, [token, classroomId, studentId]);

  const student = sp.progress.find((p) => p.student_id === studentId) ?? null;
  const studentLike = student ?? { student_id: studentId, student_name: '' };
  const instructionCount = sp.instructionCounts[studentId] ?? 0;
  const btn = 'h-9 px-3 rounded-lg border text-sm font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

  const actions = (
    <>
      <button
        type="button"
        onClick={() => openRecommendations(studentLike)}
        disabled={loadingStudentId === studentId}
        className={`${btn} border-[#19A696]/40 bg-[#19A696]/10 text-[#0E6B5E] hover:bg-[#19A696]/15`}
        title="看系統建議這位學生接下來練哪幾課"
      >
        {loadingStudentId === studentId ? '載入中…' : '推薦練習'}
      </button>
      <button
        type="button"
        onClick={() => sp.setInstructionTarget({ id: studentId, name: student?.student_name ?? '' })}
        className={`${btn} border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100`}
        title="AI 教學指示"
      >
        留言{instructionCount > 0 ? `（${instructionCount}）` : ''}
      </button>
      <button
        type="button"
        onClick={() => student && sp.setTagManagerStudent(student)}
        disabled={!student}
        className={`${btn} border-gray-300 bg-white text-gray-700 hover:bg-gray-50`}
      >
        標籤
      </button>
    </>
  );

  return (
    <div className="p-4 sm:p-5 space-y-6">
      {previewError && <p className="text-sm text-red-700">{previewError}</p>}
      <StudentDetail
        classroomId={classroomId}
        studentId={studentId}
        onBack={onBack}
        subtitle={subtitle}
        actions={actions}
        intro={
          <>
            {student && student.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {student.tags.map((t) => (
                  <span key={t.tag_name} className={`inline-block px-2 py-0.5 rounded-full text-xs border ${tagColorClass(t.color)}`}>{t.tag_name}</span>
                ))}
              </div>
            )}
            <AttentionBlock entry={atRisk} />
            {errorChars !== undefined && (
              <ErrorCharList
                title="常錯字"
                hint="在兩篇以上課文都唸錯的字（最多 10 個）"
                items={errorChars.map((c) => ({ char: c.char, note: `${c.story_count} 篇・錯 ${c.error_count} 次` }))}
                emptyText="還沒有在兩篇以上課文都唸錯的字"
              />
            )}
          </>
        }
      />

      <section aria-labelledby="student-history" className="space-y-2">
        <h4 id="student-history" className="text-base font-semibold text-gray-900">學習歷程（成績趨勢與每次練習）</h4>
        {sp.dialogueError && <p className="text-sm text-red-700">對話紀錄載入失敗：{sp.dialogueError}</p>}
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
          <StudentExpandedPanel
            classroomId={classroomId}
            studentId={studentId}
            studentName={student?.student_name ?? ''}
            sessions={sp.sessions}
            isLoadingSessions={sp.isLoadingSessions}
            sessionsError={sp.sessionsError}
            learningCurve={sp.learningCurve}
            isLoadingCurve={sp.isLoadingCurve}
            curveError={sp.curveError}
            curveStoryFilter={sp.curveStoryFilter}
            availableStories={sp.availableStories}
            loadingDialogueSessionId={sp.loadingDialogueSessionId}
            onCurveStoryFilterChange={sp.setCurveStoryFilter}
            onViewDialogue={sp.loadDialogue}
            // The table variant on every width: its phone variant squeezes the
            // lesson title to 「L…」 beside the badges, and the table fits 390px.
            variant="desktop"
          />
        </div>
      </section>

      {sp.tagManagerStudent && (
        <StudentTagManager
          studentId={sp.tagManagerStudent.student_id}
          studentName={sp.tagManagerStudent.student_name}
          currentTags={sp.tagManagerStudent.tags}
          onClose={() => sp.setTagManagerStudent(null)}
          onAddTag={sp.addTag}
          onRemoveTag={sp.removeTag}
          onTagsChanged={sp.handleTagsChanged}
        />
      )}
      {sp.dialogueModal && (
        <StudentDialogueModal
          data={sp.dialogueModal.data}
          storyTitle={sp.dialogueModal.storyTitle}
          studentName={sp.dialogueModal.studentName}
          onClose={() => sp.setDialogueModal(null)}
        />
      )}
      {sp.instructionTarget && (
        <TeacherInstructionPanel
          studentId={sp.instructionTarget.id}
          studentName={sp.instructionTarget.name}
          classroomId={classroomId}
          onClose={() => {
            sp.setInstructionTarget(null);
            sp.loadInstructionCounts(sp.progress);
          }}
        />
      )}
    </div>
  );
};

export default StudentPage;
