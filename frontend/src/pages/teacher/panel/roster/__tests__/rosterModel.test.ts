import { describe, expect, it } from 'vitest';
import type { AssignmentMatrixResponse } from '../../../../../services/teacherApi';
import {
  buildRoster,
  daysSince,
  lastPracticeLabel,
  matchesFilter,
  matchesSearch,
  sortRoster,
  type RosterRow,
} from '../rosterModel';

const NOW = new Date('2026-11-24T10:00:00');

const matrix: AssignmentMatrixResponse = {
  students: [{ id: 1, name: '王小明', account: 's01' }, { id: 2, name: '林雨萱', account: 's02' }, { id: 3, name: '陳柏宇', account: null }],
  assignments: [
    { id: 10, title: '甲', due_date: '2026-11-01T00:00:00' }, // past due
    { id: 11, title: '乙', due_date: null },
  ],
  cells: [
    { student_id: 1, assignment_id: 10, state: 'completed', score: 80, current_step: null },
    { student_id: 1, assignment_id: 11, state: 'completed', score: 91, current_step: null },
    { student_id: 2, assignment_id: 10, state: 'in_progress', score: null, current_step: null },
    { student_id: 2, assignment_id: 11, state: 'not_assigned', score: null, current_step: null },
    { student_id: 3, assignment_id: 10, state: 'not_started', score: null, current_step: null },
    { student_id: 3, assignment_id: 11, state: 'not_started', score: null, current_step: null },
  ],
};

const students = [
  { id: 1, name: '王小明', email: '', enrolled_at: '', seat_number: 12 },
  { id: 2, name: '林雨萱', email: '', enrolled_at: '', seat_number: 3 },
  { id: 3, name: '陳柏宇', email: '', enrolled_at: '', seat_number: null },
];

const rows = buildRoster(
  {
    students,
    matrix,
    progress: [
      { student_id: 1, student_name: '王小明', last_session_date: '2026-11-24T08:00:00', last_text_title: null, total_sessions: 5, tags: [] },
      { student_id: 2, student_name: '林雨萱', last_session_date: '2026-11-10T08:00:00', last_text_title: null, total_sessions: 1, tags: [] },
    ],
    atRisk: [
      { student_id: 2, student_name: '林雨萱', risk_level: 'high', risk_factors: [], recommended_actions: [], confidence_score: 1, supporting_data: {} },
      { student_id: 3, student_name: '陳柏宇', risk_level: 'insufficient_data', risk_factors: [], recommended_actions: [], confidence_score: 0, supporting_data: {} },
    ],
  },
  NOW,
);
const byId = (id: number) => rows.find((r) => r.id === id) as RosterRow;

describe('buildRoster (#4140)', () => {
  it('combines seat, task counts, average, overdue, last practice and risk per student', () => {
    expect(byId(1)).toMatchObject({ seat: 12, account: 's01', submitted: 2, assigned: 2, average: 86, overdue: 0, risk: null });
    expect(byId(2)).toMatchObject({ seat: 3, submitted: 0, assigned: 1, average: null, overdue: 1, risk: 'high' });
    // not_started on a past-due task counts as overdue; one without a due date does not
    expect(byId(3)).toMatchObject({ seat: null, assigned: 2, overdue: 1, lastPractice: null, risk: 'insufficient_data' });
  });

  it('still lists every student when the optional sources are missing', () => {
    const bare = buildRoster({ students, matrix: null, progress: null, atRisk: null }, NOW);
    expect(bare.map((r) => r.name)).toEqual(['王小明', '林雨萱', '陳柏宇']);
    expect(bare[0]).toMatchObject({ assigned: 0, average: null, lastPractice: null, risk: null });
  });
});

describe('最近練習', () => {
  it('counts calendar days and words them for teachers', () => {
    expect(daysSince('2026-11-24T00:30:00', NOW)).toBe(0);
    expect(lastPracticeLabel('2026-11-24T00:30:00', NOW)).toBe('今天');
    expect(lastPracticeLabel('2026-11-23T23:00:00', NOW)).toBe('昨天');
    expect(lastPracticeLabel('2026-11-10T08:00:00', NOW)).toBe('14 天前');
    expect(lastPracticeLabel('2026-09-01T08:00:00', NOW)).toBe('9/1');
    expect(lastPracticeLabel(null, NOW)).toBe('還沒練習');
  });
});

describe('filters and search', () => {
  it('需要關注 = medium/high risk only; 資料不足 is not flagged', () => {
    expect(rows.filter((r) => matchesFilter(r, 'attention', NOW)).map((r) => r.id)).toEqual([2]);
  });
  it('有逾期未交 and 7 天以上沒練習', () => {
    expect(rows.filter((r) => matchesFilter(r, 'overdue', NOW)).map((r) => r.id)).toEqual([2, 3]);
    expect(rows.filter((r) => matchesFilter(r, 'idle', NOW)).map((r) => r.id)).toEqual([2, 3]);
  });
  it('search matches name, account, or seat number written as 「12」 or 「12 號」', () => {
    expect(matchesSearch(byId(1), '小明')).toBe(true);
    expect(matchesSearch(byId(1), 'S01')).toBe(true);
    expect(matchesSearch(byId(1), '12')).toBe(true);
    expect(matchesSearch(byId(1), '12 號')).toBe(true);
    expect(matchesSearch(byId(2), '12')).toBe(false);
    // a number is a seat, not "any name or account containing that digit"
    expect(matchesSearch(byId(1), '1')).toBe(false);
  });
});

describe('sortRoster', () => {
  it('by seat by default, students without a seat last', () => {
    expect(sortRoster(rows, 'seat', NOW).map((r) => r.id)).toEqual([2, 1, 3]);
  });
  it('需要關注 first: high, then 資料不足, then the rest', () => {
    expect(sortRoster(rows, 'attention', NOW).map((r) => r.id)).toEqual([2, 3, 1]);
  });
  it('average low to high, no average last', () => {
    const withAvg = rows.map((r) => (r.id === 3 ? { ...r, average: 50 } : r));
    expect(sortRoster(withAvg, 'average', NOW).map((r) => r.id)).toEqual([3, 1, 2]);
  });
  it('longest without practice first, never-practised at the top', () => {
    expect(sortRoster(rows, 'idle', NOW).map((r) => r.id)).toEqual([3, 2, 1]);
  });
});
