/**
 * issue #3633 — 遊戲化模式集中成一個入口 (teacher side).
 * #4140 renamed that entry 「遊戲區」→「上課工具」 (same /teacher/game-hub),
 * and the first level became the teacher's daily jobs: 首頁／所有任務／上課工具.
 *
 * 跨班賽季 (/teacher/league) and 課堂搶答 (/teacher/live) used to be two
 * separate sidebar entries. They collapse into a single 「遊戲區」 entry
 * pointing at /teacher/game-hub, which gathers the per-class switches
 * (reusing <ClassroomPkSettingsPanel>) and links out to the existing pages
 * (see TeacherGameHubPage.test.tsx). The old routes are untouched.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { TeacherSidebar, getTeacherNavItems } from '../TeacherSidebar';

const renderWithRouter = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('getTeacherNavItems — game-hub consolidation (#3633)', () => {
  it('has exactly one 上課工具 item pointing at /teacher/game-hub', () => {
    const items = getTeacherNavItems();
    const gameHubItems = items.filter((i) => i.label === '上課工具');
    expect(gameHubItems).toHaveLength(1);
    expect(gameHubItems[0].path).toBe('/teacher/game-hub');
  });

  it('no longer has separate 跨班賽季／課堂搶答 entries', () => {
    const items = getTeacherNavItems();
    expect(items.find((i) => i.label === '跨班賽季')).toBeUndefined();
    expect(items.find((i) => i.label === '課堂搶答')).toBeUndefined();
  });

  it('is exactly 首頁／所有任務／課文庫／上課工具, in that order (#4140)', () => {
    expect(getTeacherNavItems().map((i) => [i.label, i.path])).toEqual([
      ['首頁', '/teacher-home'],
      ['所有任務', '/teacher/assignments'],
      ['課文庫', '/teacher/library'],
      ['上課工具', '/teacher/game-hub'],
    ]);
  });
});

describe('<TeacherSidebar> — renders the single 上課工具 entry (#3633, #4140)', () => {
  it('renders exactly one 上課工具 button, never the old two', () => {
    renderWithRouter(<TeacherSidebar collapsed={false} onNavigate={vi.fn()} />);
    expect(screen.getByRole('button', { name: /上課工具/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /跨班賽季/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /課堂搶答/ })).toBeNull();
  });
});
