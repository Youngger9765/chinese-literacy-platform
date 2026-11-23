/**
 * #4140: the class page's 跨班賽季 tab moved to 上課工具 (/teacher/league).
 * Its old links arrive as /teacher/league?classroom=<id>; the page must open
 * on that class and show its roster progress (formerly that tab's content).
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TeacherLeaguePage from '../TeacherLeaguePage';

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ token: 'test-token', user: { id: 1, name: '李老師' } }),
}));

vi.mock('../panel/LeagueProgressTab', () => ({
  default: ({ classroomId }: { classroomId: number }) => (
    <div data-testid="league-progress">progress-{classroomId}</div>
  ),
}));

vi.mock('../../../services/classroomApi', async (orig) => ({
  ...(await orig<typeof import('../../../services/classroomApi')>()),
  listMyClassrooms: vi.fn(() =>
    Promise.resolve({
      items: [
        { id: 1, name: '三年甲班', teacher_id: 1, school_id: 1, grade: 3, created_at: '', student_count: 2, league: true },
        { id: 2, name: '五年乙班', teacher_id: 1, school_id: 1, grade: 5, created_at: '', student_count: 4, league: true },
      ],
      total: 2,
    }),
  ),
}));

vi.mock('../../../services/leagueApi', async (orig) => ({
  ...(await orig<typeof import('../../../services/leagueApi')>()),
  listInvitations: vi.fn(() => Promise.resolve([])),
  listClassroomSeasons: vi.fn(() => Promise.resolve([])),
  getSeasonBoard: vi.fn(),
}));

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <TeacherLeaguePage />
    </MemoryRouter>,
  );
}

describe('TeacherLeaguePage — ?classroom= from the old class tab (#4140)', () => {
  it('opens on the class named in ?classroom= and shows its roster progress', async () => {
    renderAt('/teacher/league?classroom=2');
    expect(await screen.findByTestId('league-progress')).toHaveTextContent('progress-2');
    expect(screen.getByLabelText('選擇班級')).toHaveValue('2');
  });

  it('falls back to the first owned class without the param', async () => {
    renderAt('/teacher/league');
    await waitFor(() => expect(screen.getByTestId('league-progress')).toHaveTextContent('progress-1'));
  });

  it('ignores a ?classroom= the teacher does not own', async () => {
    renderAt('/teacher/league?classroom=999');
    await waitFor(() => expect(screen.getByTestId('league-progress')).toHaveTextContent('progress-1'));
  });
});
