/**
 * #4140: the student page — 需要關注 (early-intervention reasons and actions),
 * 任務紀錄 (StudentDetail), 學習歷程 (StudentExpandedPanel), with
 * 推薦練習／留言／標籤 next to the name. Also carries the #3220 naming lock that
 * used to sit on StudentProgressCard: the button is 「推薦練習」 and nothing on
 * the page promises the teacher can see the student's screen.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { AtRiskStudent } from '../../../../../services/teacherApi';

vi.mock('../../../../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));

const handleRowClick = vi.fn();
const setInstructionTarget = vi.fn();
const progressHook = {
  progress: [{ student_id: 7, student_name: '小美', last_session_date: null, last_text_title: null, total_sessions: 2, tags: [{ tag_name: '閱讀慢', color: 'amber' }] }],
  sessions: [], isLoadingSessions: false, sessionsError: null, learningCurve: [], isLoadingCurve: false, curveError: null,
  curveStoryFilter: '', availableStories: [], loadingDialogueSessionId: null, setCurveStoryFilter: vi.fn(), loadDialogue: vi.fn(),
  dialogueModal: null, setDialogueModal: vi.fn(), dialogueError: null, instructionTarget: null, setInstructionTarget,
  instructionCounts: { 7: 2 }, tagManagerStudent: null, setTagManagerStudent: vi.fn(), addTag: vi.fn(), removeTag: vi.fn(),
  handleTagsChanged: vi.fn(), loadInstructionCounts: vi.fn(), handleRowClick,
};
vi.mock('../../../hooks/useStudentProgress', () => ({ useStudentProgress: () => progressHook }));
const openRecommendations = vi.fn();
vi.mock('../../../hooks/useStudentRecommendations', () => ({
  useStudentRecommendations: () => ({ openRecommendations, loadingStudentId: null, error: null }),
}));
vi.mock('../../../components/StudentExpandedPanel', () => ({ default: () => <div data-testid="history" /> }));
vi.mock('../../../TeacherInstructionPanel', () => ({ default: () => null }));

const getAtRiskStudents = vi.fn();
const getCrossTextAnalysis = vi.fn();
vi.mock('../../../../../services/teacherApi', async (orig) => ({
  ...(await orig<typeof import('../../../../../services/teacherApi')>()),
  getAtRiskStudents: (...a: unknown[]) => getAtRiskStudents(...a),
  getCrossTextAnalysis: (...a: unknown[]) => getCrossTextAnalysis(...a),
  getStudentAssignments: vi.fn(async () => ({ student_id: 7, student_name: '小美', rows: [] })),
}));
vi.mock('../../../../../services/classroomApi', async (orig) => ({
  ...(await orig<typeof import('../../../../../services/classroomApi')>()),
  getClassroomDetail: vi.fn(async () => ({ id: 9, students: [{ id: 7, name: '小美', email: '', enrolled_at: '', seat_number: 12 }] })),
}));

import StudentPage from '../StudentPage';

const risk = (over: Partial<AtRiskStudent>): AtRiskStudent => ({
  student_id: 7, student_name: '小美', risk_level: 'high', risk_factors: ['連續 3 次分數下降'],
  recommended_actions: ['安排一對一朗讀'], confidence_score: 0.8, supporting_data: {}, ...over,
});

/** The class's cross-text analysis with student 7's repeated characters (and someone else's). */
const crossText = (chars: Array<{ char: string; error_count: number; story_count: number }>) => ({
  classroom_id: 9, student_patterns: [
    { student_id: 8, repeated_error_chars: [{ char: '別', error_count: 9, story_count: 4, story_slugs: [] }] },
    { student_id: 7, repeated_error_chars: chars.map((c) => ({ ...c, story_slugs: [] })) },
  ],
});

/** Phrases that would make a teacher think they can see the student's screen (#3220). */
const FORBIDDEN = ['以學生身分預覽', '看到他的畫面', '看他的畫面', '學生的畫面', '即時畫面', '實際看到什麼'];

function renderPage() {
  return render(
    <MemoryRouter>
      <StudentPage classroomId={9} studentId={7} onBack={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('StudentPage (#4140)', () => {
  beforeEach(() => {
    handleRowClick.mockReset();
    setInstructionTarget.mockReset();
    openRecommendations.mockReset();
    getAtRiskStudents.mockReset().mockResolvedValue([risk({})]);
    getCrossTextAnalysis.mockReset().mockResolvedValue(crossText([]));
  });

  it('shows the name with seat number, tags, and the 需要關注 reasons and suggestions', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: '小美' })).toBeInTheDocument();
    expect(await screen.findByText('12 號')).toBeInTheDocument();
    expect(screen.getByText('閱讀慢')).toBeInTheDocument();
    const block = await screen.findByRole('region', { name: '需要關注' });
    expect(block).toHaveTextContent('需要介入');
    expect(block).toHaveTextContent('連續 3 次分數下降');
    expect(block).toHaveTextContent('安排一對一朗讀');
  });

  it('says plainly when there is nothing to worry about', async () => {
    getAtRiskStudents.mockResolvedValue([risk({ risk_level: 'low' })]);
    renderPage();
    expect(await screen.findByText('目前沒有需要特別注意的地方')).toBeInTheDocument();
  });

  it('loads the learning history once (handleRowClick toggles, so not twice)', async () => {
    renderPage();
    await screen.findByTestId('history');
    expect(handleRowClick).toHaveBeenCalledTimes(1);
    expect(handleRowClick).toHaveBeenCalledWith(7);
  });

  it('留言 opens the AI instruction panel and shows the count', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '留言（2）' }));
    expect(setInstructionTarget).toHaveBeenCalledWith({ id: 7, name: '小美' });
  });

  it('#3220: the button is 「推薦練習」, never 「預覽」', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '推薦練習' }));
    expect(openRecommendations).toHaveBeenCalledWith(expect.objectContaining({ student_id: 7 }));
    expect(screen.queryByRole('button', { name: /^預覽$/ })).toBeNull();
  });

  it('#3220: nothing on the page (tooltips included) promises the student\'s screen', async () => {
    const { container } = renderPage();
    await screen.findByRole('region', { name: '需要關注' });
    for (const phrase of FORBIDDEN) expect(container.innerHTML).not.toContain(phrase);
  });

  it('shows 常錯字: this student\'s characters misread in two or more lessons', async () => {
    getCrossTextAnalysis.mockResolvedValue(crossText([
      { char: '喝', error_count: 5, story_count: 3 },
      { char: '采', error_count: 2, story_count: 2 },
    ]));
    renderPage();
    const block = await screen.findByRole('region', { name: '常錯字' });
    expect(block).toHaveTextContent('在兩篇以上課文都唸錯的字');
    expect(within(block).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['喝3 篇・錯 5 次', '采2 篇・錯 2 次']);
    expect(block).not.toHaveTextContent('別');
  });

  it('says so when there are none yet', async () => {
    renderPage();
    expect(await screen.findByText('還沒有在兩篇以上課文都唸錯的字')).toBeInTheDocument();
  });

  it('shows nothing (not "none") when the analysis fails to load', async () => {
    getCrossTextAnalysis.mockRejectedValue(new Error('500'));
    renderPage();
    await screen.findByRole('region', { name: '需要關注' });
    expect(screen.queryByRole('region', { name: '常錯字' })).toBeNull();
    expect(screen.queryByText('還沒有在兩篇以上課文都唸錯的字')).toBeNull();
  });
});
