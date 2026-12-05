/**
 * StudentDetail — one student's tasks (#3376).
 *
 * Each task's status, score, the three parts and the characters they misread
 * (老師回饋：「看不到他們究竟錯了哪些」), each with a link to the answer record.
 * #4140: the class roster that used to live in this file moved to
 * roster/StudentRoster; StudentDetail is the core of the student page
 * (roster/StudentPage), which adds 需要關注 and 學習歷程 around it. 學習歷程
 * lists every practice session (self-practice included, with 報告／對話), so
 * the separate 自主練習 list that used to sit here was dropped as a duplicate.
 */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import { StudentAssignmentsResponse, getStudentAssignments } from '../../../services/teacherApi';
import { CellBadge, distinctTitles, isOverdue } from './AssignmentMatrixGrid';

/**
 * Issue #3682: a student stuck mid-lesson (state in_progress / pending) has
 * nothing in 朗讀/理解/生字 yet, so without this link their row was a dead
 * end — "進行中" and nothing else. Whenever session_id is present (set as
 * soon as the student starts, regardless of status) this links to the one
 * page that already renders what they've answered step by step.
 */
function AnswerRecordLink({ studentId, sessionId }: { studentId: number; sessionId: number | null }) {
  if (sessionId === null) return null;
  return (
    <Link
      to={`/teacher/students/${studentId}/sessions/${sessionId}/report`}
      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-sm text-xs font-medium text-[#11806F] border border-[#19A696]/30 hover:bg-[#19A696]/10 transition-colors whitespace-nowrap"
      title="查看這位學生目前答過的內容"
    >
      作答紀錄
    </Link>
  );
}

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v)}`);

export function StudentDetail({
  classroomId,
  studentId,
  onBack,
  onlyAssignmentId,
  backLabel = '← 回學生名單',
  subtitle,
  actions,
  intro,
}: {
  classroomId: number;
  studentId: number;
  onBack: () => void;
  /** Opened from one assignment: show only that one (codex screen audit #6). */
  onlyAssignmentId?: number;
  backLabel?: string;
  /** #4140 student page: e.g. 「12 號 · s1203」 under the name. */
  subtitle?: string;
  /** #4140 student page: buttons next to the name (推薦練習／留言／標籤). */
  actions?: React.ReactNode;
  /** #4140 student page: shown above the task table (需要關注). */
  intro?: React.ReactNode;
}) {
  const { token } = useAuth();
  const [data, setData] = useState<StudentAssignmentsResponse | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    setData(null);
    setError('');
    getStudentAssignments(token, classroomId, studentId)
      .then(setData)
      .catch(() => setError('無法載入這位學生的任務'));
  }, [token, classroomId, studentId]);

  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="text-sm text-gray-500 hover:text-gray-800 cursor-pointer">
        {backLabel}
      </button>
      {error && <p className="text-red-600">{error}</p>}
      {!data && !error && <div className="h-40 rounded-xl bg-gray-100 animate-pulse" />}
      {data && (() => {
        const titles = distinctTitles(data.rows.map((r) => ({ id: r.assignment_id, title: r.title })));
        const rows = (onlyAssignmentId ? data.rows.filter((r) => r.assignment_id === onlyAssignmentId) : data.rows)
          .map((r) => ({ ...r, title: titles.get(r.assignment_id) ?? r.title }));
        // Every part empty for every row: one sentence instead of columns of dashes (codex screen audit #1).
        const noParts = rows.every((r) => r.reading_accuracy === null && r.comprehension === null && r.vocab === null && r.error_chars.length === 0);
        return (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-xl font-bold text-gray-900">{data.student_name}</h3>
              {subtitle && <p className="text-sm text-gray-500 mt-0.5">{subtitle}</p>}
            </div>
            {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
          </div>
          {intro}
          <h4 className="text-base font-semibold text-gray-900 pt-1">任務紀錄</h4>
          {rows.length === 0 ? (
            <p className="text-gray-500">這個班級還沒有指派任務</p>
          ) : (
            <>
            <ul className="sm:hidden space-y-3" aria-label="這位學生的任務（手機）">
              {rows.map((r) => (
                <li key={r.assignment_id} className="rounded-xl border border-gray-200 p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-gray-900">{r.title}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <CellBadge cell={{ student_id: studentId, assignment_id: r.assignment_id, state: r.state, score: r.score, current_step: r.current_step }} overdue={isOverdue(r.due_date)} />
                      <AnswerRecordLink studentId={studentId} sessionId={r.session_id} />
                    </div>
                  </div>
                  {!noParts && <div className="grid grid-cols-3 gap-2 text-center text-sm">
                    <div><div className="text-gray-500">朗讀</div><div className="font-semibold tabular-nums">{pct(r.reading_accuracy)}</div></div>
                    <div><div className="text-gray-500">理解</div><div className="font-semibold tabular-nums">{pct(r.comprehension)}</div></div>
                    <div><div className="text-gray-500">生字</div><div className="font-semibold tabular-nums">{pct(r.vocab)}</div></div>
                  </div>}
                  {r.error_chars.length > 0 && (
                    <p className="text-sm"><span className="text-gray-500">唸錯的字 </span><span className="text-red-700 tracking-widest">{r.error_chars.join('')}</span></p>
                  )}
                </li>
              ))}
            </ul>
            <table className="hidden sm:table w-full text-left" aria-label="這位學生的任務">
              <thead>
                <tr className="text-sm text-gray-500 border-b border-gray-200">
                  <th className="py-2 font-medium">任務</th>
                  <th className="py-2 font-medium">狀態</th>
                  {!noParts && <th className="py-2 font-medium text-right">朗讀</th>}
                  {!noParts && <th className="py-2 font-medium text-right">理解</th>}
                  {!noParts && <th className="py-2 font-medium text-right">生字</th>}
                  {!noParts && <th className="py-2 font-medium pl-4">唸錯的字</th>}
                  <th className="py-2 font-medium pl-4">作答紀錄</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.assignment_id} className="border-b border-gray-100 align-top">
                    <td className="py-3 font-medium text-gray-900">{r.title}</td>
                    <td className="py-3">
                      <CellBadge cell={{ student_id: studentId, assignment_id: r.assignment_id, state: r.state, score: r.score, current_step: r.current_step }} overdue={isOverdue(r.due_date)} />
                    </td>
                    {!noParts && <>
                    <td className="py-3 text-right tabular-nums">{pct(r.reading_accuracy)}</td>
                    <td className="py-3 text-right tabular-nums">{pct(r.comprehension)}</td>
                    <td className="py-3 text-right tabular-nums">{pct(r.vocab)}</td>
                    <td className="py-3 pl-4">
                      {r.error_chars.length > 0 ? (
                        <span className="text-red-700 tracking-widest">{r.error_chars.join('')}</span>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                    </>}
                    <td className="py-3 pl-4">
                      <AnswerRecordLink studentId={studentId} sessionId={r.session_id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </>
          )}
          {noParts ? (
            <p className="text-sm text-gray-600">
              這些任務沒有記錄到朗讀、理解、生字的分項成績——點「作答紀錄」看他目前做到哪裡、答了什麼
            </p>
          ) : (
            <p className="text-sm text-gray-500">「—」代表這份任務沒有記錄到那一部分</p>
          )}
        </>
        );
      })()}
    </div>
  );
}
