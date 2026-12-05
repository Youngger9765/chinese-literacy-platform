/**
 * #4140: 上課工具's 「開始搶答」 opens /teacher/live?classroom=<id>; the setup
 * page must start with that class picked (and ignore an id it does not know).
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('../../../../services/api', () => ({
  fetchStories: vi.fn(async () => ({ stories: [], grades: [] })),
  fetchStory: vi.fn(),
}));
vi.mock('../../../../services/classroomApi', async (orig) => ({
  ...(await orig<typeof import('../../../../services/classroomApi')>()),
  listMyClassrooms: vi.fn(async () => ({
    items: [
      { id: 1, name: '四年甲班', grade: 4, is_active: true, live_quiz: true },
      { id: 2, name: '五年乙班', grade: 5, is_active: true, live_quiz: true },
    ],
    total: 2,
  })),
}));

import TeacherLiveQuizSetup from '../TeacherLiveQuizSetup';

const classSelect = () =>
  screen.getByRole('heading', { name: '開給本班（選用）' }).parentElement!.querySelector('select')!;

function renderAt(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <TeacherLiveQuizSetup onCreated={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('TeacherLiveQuizSetup ?classroom= (#4140)', () => {
  it('starts with the class from 上課工具 picked', async () => {
    renderAt('/teacher/live?classroom=2');
    await waitFor(() => expect(classSelect().value).toBe('2'));
  });

  it('stays on 不指定班級 without the param or with an unknown id', async () => {
    renderAt('/teacher/live?classroom=99');
    await screen.findByRole('option', { name: '五年乙班' });
    expect(classSelect().value).toBe('');
  });
});
