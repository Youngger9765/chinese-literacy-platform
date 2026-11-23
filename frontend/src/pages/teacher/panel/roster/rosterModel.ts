/**
 * 班級數據 student roster — the data model (#4140).
 *
 * One row per student, built from four existing reads (no new endpoint):
 *   - classroom detail      → 座號 (seat_number)
 *   - assignment matrix     → 任務已交 / 逾期未交 / 平均 (same numbers as 指派任務)
 *   - classroom progress    → 最近練習 / 練習次數 / 標籤
 *   - at-risk students      → 需要關注 (早期介入的風險等級)
 * A class has dozens of students, so the page needs search, filters and
 * sorting — all pure functions here so they are testable without the UI.
 */
import type { StudentInClassroomResponse } from '../../../../services/classroomApi';
import type {
  AssignmentMatrixResponse,
  AtRiskStudent,
  StudentProgress,
  StudentTag,
} from '../../../../services/teacherApi';
import { isOverdue } from '../AssignmentMatrixGrid';

export type RiskLevel = AtRiskStudent['risk_level'];

export interface RosterRow {
  id: number;
  seat: number | null;
  name: string;
  account: string | null;
  submitted: number;
  assigned: number;
  overdue: number;
  average: number | null;
  lastPractice: string | null;
  totalSessions: number;
  tags: StudentTag[];
  risk: RiskLevel | null;
}

export interface RosterSources {
  students: StudentInClassroomResponse[];
  matrix: AssignmentMatrixResponse | null;
  progress: StudentProgress[] | null;
  atRisk: AtRiskStudent[] | null;
}

export function buildRoster({ students, matrix, progress, atRisk }: RosterSources, now: Date = new Date()): RosterRow[] {
  const progressById = new Map((progress ?? []).map((p) => [p.student_id, p]));
  const riskById = new Map((atRisk ?? []).map((r) => [r.student_id, r.risk_level]));
  const accountById = new Map((matrix?.students ?? []).map((s) => [s.id, s.account ?? null]));
  const dueById = new Map((matrix?.assignments ?? []).map((a) => [a.id, a.due_date]));

  return students.map((s) => {
    const cells = (matrix?.cells ?? []).filter((c) => c.student_id === s.id && c.state !== 'not_assigned');
    const done = cells.filter((c) => c.state === 'completed');
    const scores = done.map((c) => c.score).filter((v): v is number => v !== null);
    const overdue = cells.filter(
      (c) => c.state !== 'completed' && isOverdue(dueById.get(c.assignment_id) ?? null, now),
    ).length;
    const p = progressById.get(s.id);
    return {
      id: s.id,
      seat: s.seat_number ?? null,
      name: s.name,
      account: accountById.get(s.id) ?? null,
      submitted: done.length,
      assigned: cells.length,
      overdue,
      average: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
      lastPractice: p?.last_session_date ?? null,
      totalSessions: p?.total_sessions ?? 0,
      tags: p?.tags ?? [],
      risk: riskById.get(s.id) ?? null,
    };
  });
}

// ── 最近練習 ────────────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;

/** Whole days since the last practice (calendar days in local time), or null if never. */
export function daysSince(iso: string | null, now: Date = new Date()): number | null {
  if (!iso) return null;
  const then = new Date(iso);
  const a = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(0, Math.round((b - a) / DAY));
}

export function lastPracticeLabel(iso: string | null, now: Date = new Date()): string {
  const d = daysSince(iso, now);
  if (d === null) return '還沒練習';
  if (d === 0) return '今天';
  if (d === 1) return '昨天';
  if (d < 30) return `${d} 天前`;
  const date = new Date(iso as string);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/** A week without practice is worth a look. */
export const IDLE_DAYS = 7;

export function isIdle(row: RosterRow, now: Date = new Date()): boolean {
  const d = daysSince(row.lastPractice, now);
  return d === null || d >= IDLE_DAYS;
}

// ── 需要關注 ────────────────────────────────────────────────────────────────

export function needsAttention(row: RosterRow): boolean {
  return row.risk === 'high' || row.risk === 'medium';
}

export const RISK_LABEL: Record<RiskLevel, string> = {
  high: '需要介入',
  medium: '留意',
  low: '',
  insufficient_data: '資料不足',
};

const RISK_RANK: Record<RiskLevel, number> = { high: 0, medium: 1, insufficient_data: 2, low: 3 };

// ── Filters and sorting ────────────────────────────────────────────────────

export type RosterFilter = 'all' | 'attention' | 'overdue' | 'idle';

export const FILTER_LABEL: Record<RosterFilter, string> = {
  all: '全部',
  attention: '需要關注',
  overdue: '有逾期未交',
  idle: `${IDLE_DAYS} 天以上沒練習`,
};

export function matchesFilter(row: RosterRow, filter: RosterFilter, now: Date = new Date()): boolean {
  switch (filter) {
    case 'attention':
      return needsAttention(row);
    case 'overdue':
      return row.overdue > 0;
    case 'idle':
      return isIdle(row, now);
    default:
      return true;
  }
}

/**
 * A number (「12」 or 「12 號」) means a seat — teachers call on students by
 * seat — so it matches that seat exactly (or an account that is exactly that
 * number), not every name/account containing the digit. Anything else
 * matches part of the name or account.
 */
export function matchesSearch(row: RosterRow, query: string): boolean {
  const raw = query.trim().toLowerCase();
  if (!raw) return true;
  const seatQuery = raw.replace(/\s*號$/, '');
  if (/^\d+$/.test(seatQuery)) {
    return (row.seat !== null && String(row.seat) === seatQuery) || (row.account ?? '').toLowerCase() === seatQuery;
  }
  return row.name.toLowerCase().includes(raw) || (row.account ?? '').toLowerCase().includes(raw);
}

export type RosterSort = 'seat' | 'attention' | 'average' | 'idle';

export const SORT_LABEL: Record<RosterSort, string> = {
  seat: '依座號',
  attention: '需要關注的在前',
  average: '平均由低到高',
  idle: '最久沒練習的在前',
};

function bySeat(a: RosterRow, b: RosterRow): number {
  if (a.seat !== null && b.seat !== null && a.seat !== b.seat) return a.seat - b.seat;
  if (a.seat === null && b.seat !== null) return 1;
  if (a.seat !== null && b.seat === null) return -1;
  return a.name.localeCompare(b.name, 'zh-TW');
}

export function sortRoster(rows: RosterRow[], sort: RosterSort, now: Date = new Date()): RosterRow[] {
  const out = [...rows];
  switch (sort) {
    case 'attention':
      return out.sort((a, b) => RISK_RANK[a.risk ?? 'low'] - RISK_RANK[b.risk ?? 'low'] || b.overdue - a.overdue || bySeat(a, b));
    case 'average':
      return out.sort((a, b) => {
        if (a.average === null && b.average === null) return bySeat(a, b);
        if (a.average === null) return 1;
        if (b.average === null) return -1;
        return a.average - b.average || bySeat(a, b);
      });
    case 'idle':
      return out.sort((a, b) => {
        const da = daysSince(a.lastPractice, now);
        const db = daysSince(b.lastPractice, now);
        if (da === null && db === null) return bySeat(a, b);
        if (da === null) return -1;
        if (db === null) return 1;
        return db - da || bySeat(a, b);
      });
    default:
      return out.sort(bySeat);
  }
}
