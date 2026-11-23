/**
 * 班級數據 — the class's student roster (#4140).
 *
 * Replaces 班級數據's six sub-pages (今日總覽 / 學生總表 / 早期介入 / 錯字熱力圖 /
 * 學習分析 / 詳細學習紀錄) with one list; a student's details are one click
 * away on their own page. Built for real class sizes (a few dozen students):
 *   - one compact row per student; on wide screens a table with a sticky
 *     header inside its own scroll area, on phones a two-line list
 *   - search by name, account or seat number; filter chips with counts
 *     (需要關注 / 有逾期未交 / 一週以上沒練習); sort by seat (default),
 *     attention, average or idle time
 *   - filter / sort / search live in the URL (rf / rs / rq), so opening a
 *     student and coming back keeps the teacher's place
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../../contexts/AuthContext';
import { getClassroomDetail, type StudentInClassroomResponse } from '../../../../services/classroomApi';
import {
  getAssignmentMatrix,
  getAtRiskStudents,
  getClassroomProgress,
  type AssignmentMatrixResponse,
  type AtRiskStudent,
  type StudentProgress,
} from '../../../../services/teacherApi';
import { tagColorClass } from '../../components/studentProgressUtils';
import {
  FILTER_LABEL,
  RISK_LABEL,
  SORT_LABEL,
  buildRoster,
  daysSince,
  IDLE_DAYS,
  lastPracticeLabel,
  matchesFilter,
  matchesSearch,
  sortRoster,
  type RiskLevel,
  type RosterFilter,
  type RosterRow,
  type RosterSort,
} from './rosterModel';

interface StudentRosterProps {
  classroomId: number;
  onSelectStudent: (id: number) => void;
  /** Empty class: take the teacher to where students are added. */
  onAddStudents?: () => void;
  /** Old ?view=at-risk links open the roster on 需要關注. */
  initialFilter?: RosterFilter;
}

const FILTERS: RosterFilter[] = ['all', 'attention', 'overdue', 'idle'];
const SORTS: RosterSort[] = ['seat', 'attention', 'average', 'idle'];

const RISK_BADGE: Record<'high' | 'medium', string> = {
  high: 'bg-red-50 text-red-700 border border-red-200',
  medium: 'bg-amber-50 text-amber-800 border border-amber-200',
};

/**
 * Only 需要介入 / 留意 get a badge. 資料不足 is common (everyone at the start
 * of a term, anyone who has not practised), so on a class of dozens it is
 * faint text on wide screens and left out of the phone list — otherwise it
 * drowns the few students who actually need the teacher.
 */
function RiskBadge({ risk, compact = false }: { risk: RiskLevel | null; compact?: boolean }) {
  if (risk === 'high' || risk === 'medium') {
    return <span className={`inline-block px-1.5 py-0.5 rounded-md text-xs whitespace-nowrap ${RISK_BADGE[risk]}`}>{RISK_LABEL[risk]}</span>;
  }
  if (risk === 'insufficient_data' && !compact) {
    return <span className="text-xs text-gray-400 whitespace-nowrap" title="練習紀錄還太少，系統還無法判斷">{RISK_LABEL[risk]}</span>;
  }
  return null;
}

function LastPractice({ iso }: { iso: string | null }) {
  const d = daysSince(iso);
  const stale = d === null || d >= IDLE_DAYS;
  return <span className={stale ? 'text-red-700' : 'text-gray-700'}>{lastPracticeLabel(iso)}</span>;
}

/** Table cell padding: tighter on tablets (the app sidebar leaves ~450px), roomier on desktops. */
const CELL = 'px-2 lg:px-3 py-2';

const pick = <T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T =>
  raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;

const StudentRoster: React.FC<StudentRosterProps> = ({ classroomId, onSelectStudent, onAddStudents, initialFilter = 'all' }) => {
  const { token } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = pick(searchParams.get('rf'), FILTERS, initialFilter);
  const sort = pick(searchParams.get('rs'), SORTS, 'seat');
  const query = searchParams.get('rq') ?? '';

  const [students, setStudents] = useState<StudentInClassroomResponse[] | null>(null);
  const [matrix, setMatrix] = useState<AssignmentMatrixResponse | null>(null);
  const [progress, setProgress] = useState<StudentProgress[] | null>(null);
  const [atRisk, setAtRisk] = useState<AtRiskStudent[] | null>(null);
  const [error, setError] = useState('');
  const [partial, setPartial] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setError('');
    setPartial(false);
    setStudents(null);
    // The roster itself only needs the class; the rest fills columns in as it arrives.
    getClassroomDetail(token, classroomId)
      .then((d) => !cancelled && setStudents(d.students))
      .catch(() => !cancelled && setError('無法載入學生名單'));
    const optional = <T,>(p: Promise<T>, set: (v: T) => void) =>
      p.then((v) => !cancelled && set(v)).catch(() => !cancelled && setPartial(true));
    optional(getAssignmentMatrix(token, classroomId), setMatrix);
    optional(getClassroomProgress(token, classroomId), setProgress);
    optional(getAtRiskStudents(token, classroomId), setAtRisk);
    return () => {
      cancelled = true;
    };
  }, [token, classroomId, reload]);

  const rows = useMemo(
    () => (students ? buildRoster({ students, matrix, progress, atRisk }) : []),
    [students, matrix, progress, atRisk],
  );
  const counts = useMemo(() => {
    const c = {} as Record<RosterFilter, number>;
    for (const f of FILTERS) c[f] = rows.filter((r) => matchesFilter(r, f)).length;
    return c;
  }, [rows]);
  const visible = useMemo(
    () => sortRoster(rows.filter((r) => matchesFilter(r, filter) && matchesSearch(r, query)), sort),
    [rows, filter, query, sort],
  );

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (value === null || value === '') next.delete(key);
    else next.set(key, value);
    setSearchParams(next, { replace: true });
  };

  if (error) {
    return (
      <div className="p-5">
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error} <button type="button" onClick={() => setReload((n) => n + 1)} className="underline cursor-pointer">重試</button>
        </p>
      </div>
    );
  }

  if (students === null) {
    return (
      <div className="p-5 space-y-2" aria-label="載入中">
        {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-10 rounded-lg bg-gray-100 animate-pulse" />)}
      </div>
    );
  }

  if (students.length === 0) {
    return (
      <div className="p-8 text-center">
        <p className="text-gray-700 font-medium">這個班還沒有學生</p>
        {onAddStudents && (
          <button
            type="button"
            onClick={onAddStudents}
            className="mt-3 h-10 px-4 rounded-lg bg-[#11806F] hover:bg-[#0E7366] text-white text-sm font-medium cursor-pointer"
          >
            到班級設定加學生
          </button>
        )}
      </div>
    );
  }

  const tagsOf = (r: RosterRow) =>
    r.tags.map((t) => (
      <span key={t.tag_name} className={`inline-block px-1.5 py-0.5 rounded-full text-xs border ${tagColorClass(t.color)}`}>{t.tag_name}</span>
    ));

  return (
    <div className="p-4 sm:p-5 space-y-3">
      {/* One row even on phones: every line above the list is a student the teacher can't see. */}
      <div className="flex gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setParam('rq', e.target.value)}
          placeholder="搜尋姓名或座號"
          aria-label="搜尋學生"
          className="min-w-0 flex-1 h-10 px-3 rounded-lg border border-gray-300 text-sm bg-white"
        />
        <select
          value={sort}
          onChange={(e) => setParam('rs', e.target.value === 'seat' ? null : e.target.value)}
          aria-label="排序"
          className="shrink-0 max-w-[45%] h-10 px-2 sm:px-3 rounded-lg border border-gray-300 text-sm bg-white"
        >
          {SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="篩選學生">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setParam('rf', f === 'all' ? null : f)}
            className={`h-8 px-3 rounded-full text-sm cursor-pointer ${
              filter === f ? 'bg-gray-900 text-white' : 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-50'
            }`}
          >
            {FILTER_LABEL[f]} {counts[f]}
          </button>
        ))}
        <span className="ml-auto text-xs text-gray-500">
          顯示 {visible.length} / {rows.length} 位
        </span>
      </div>

      {partial && (
        <p className="text-xs text-amber-700">部分欄位沒有載入成功（顯示「—」），名單本身是完整的</p>
      )}

      {visible.length === 0 ? (
        <p className="py-8 text-center text-sm text-gray-500">
          沒有符合的學生{' '}
          <button
            type="button"
            onClick={() => {
              const next = new URLSearchParams(searchParams);
              next.delete('rf');
              next.delete('rq');
              setSearchParams(next, { replace: true });
            }}
            className="underline cursor-pointer"
          >
            清除篩選
          </button>
        </p>
      ) : (
        <>
          {/* Phone: two lines per student, the whole row opens them. */}
          <ul className="md:hidden divide-y divide-gray-100 rounded-xl border border-gray-200" aria-label="學生名單">
            {visible.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onSelectStudent(r.id)}
                  className="w-full px-3 py-2.5 text-left hover:bg-gray-50 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <span className="w-7 shrink-0 text-xs text-gray-400 tabular-nums">{r.seat ?? ''}</span>
                    <span className="font-medium text-gray-900 truncate">{r.name}</span>
                    <RiskBadge risk={r.risk} compact />
                  </span>
                  <span className="mt-0.5 flex flex-wrap gap-x-3 pl-9 text-xs text-gray-500">
                    <span>已交 {r.submitted}/{r.assigned}{r.overdue > 0 && <span className="text-red-700">（逾期 {r.overdue}）</span>}</span>
                    <span>平均 {r.average ?? '—'}</span>
                    <span>練習 <LastPractice iso={r.lastPractice} /></span>
                  </span>
                </button>
              </li>
            ))}
          </ul>

          {/* Wide screens: a table whose header stays put while a long class scrolls. */}
          <div className="hidden md:block max-h-[70vh] overflow-auto rounded-xl border border-gray-200">
            <table className="w-full text-sm" aria-label="學生名單">
              <thead className="sticky top-0 z-[1] bg-gray-50 text-left text-gray-500 whitespace-nowrap">
                <tr>
                  <th className={`${CELL} font-medium w-12`}>座號</th>
                  <th className={`${CELL} font-medium`}>學生</th>
                  <th className={`${CELL} font-medium`}>需要關注</th>
                  <th className={`${CELL} font-medium text-right`} title="已交的任務／指派給他的任務">已交</th>
                  <th className={`${CELL} font-medium text-right`} title="過了期限還沒交的任務數">逾期</th>
                  <th className={`${CELL} font-medium text-right`} title="已交任務的平均分數">平均</th>
                  <th className={`${CELL} font-medium`}>最近練習</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visible.map((r) => (
                  <tr key={r.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => onSelectStudent(r.id)}>
                    <td className={`${CELL} text-gray-500 tabular-nums`}>{r.seat ?? '—'}</td>
                    <td className={CELL}>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectStudent(r.id);
                          }}
                          className="font-medium text-gray-900 hover:text-[#11806F] hover:underline cursor-pointer"
                        >
                          {r.name}
                        </button>
                        {r.account && <span className="hidden lg:inline text-xs text-gray-400">{r.account}</span>}
                        {tagsOf(r)}
                      </span>
                    </td>
                    <td className={CELL}><RiskBadge risk={r.risk} /></td>
                    <td className={`${CELL} text-right tabular-nums whitespace-nowrap`}>{r.submitted} / {r.assigned}</td>
                    <td className={`${CELL} text-right tabular-nums ${r.overdue > 0 ? 'text-red-700 font-semibold' : 'text-gray-400'}`}>
                      {r.overdue > 0 ? r.overdue : '—'}
                    </td>
                    <td className={`${CELL} text-right tabular-nums`}>{r.average ?? '—'}</td>
                    <td className={`${CELL} whitespace-nowrap`}><LastPractice iso={r.lastPractice} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};

export default StudentRoster;
