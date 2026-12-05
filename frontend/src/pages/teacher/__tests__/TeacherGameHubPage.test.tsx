/**
 * 上課工具 (/teacher/game-hub) — #3633 遊戲區, reshaped for #4140.
 *
 * One class at a time (picked at the top, ?classroom= keeps it): 課堂即時
 * (LiveMonitorTab, moved out of 班級數據 → 今日總覽), and 課堂搶答 / 班級內 PK /
 * 跨班賽季 with their on/off state for that class. The switches themselves are
 * only in 班級設定 now — this page links there instead of changing them.
 */
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ token: 'fake-token' }),
}));

const { listMyClassrooms } = vi.hoisted(() => ({ listMyClassrooms: vi.fn() }));
vi.mock('../../../services/classroomApi', async () => {
  const actual = await vi.importActual<typeof import('../../../services/classroomApi')>('../../../services/classroomApi');
  return { ...actual, listMyClassrooms };
});

vi.mock('../LiveMonitorTab', () => ({
  default: ({ classroomId }: { classroomId: number }) => <div data-testid="live-monitor">live-{classroomId}</div>,
}));

const panelRendered = vi.fn();
vi.mock('../ClassroomPkSettingsPanel', () => ({
  default: () => {
    panelRendered();
    return null;
  },
}));

import TeacherGameHubPage from '../TeacherGameHubPage';

function classroom(overrides: Partial<{
  id: number; name: string; grade: number | null; is_active: boolean; pk_human: boolean; league: boolean; live_quiz: boolean;
}> = {}) {
  return {
    id: 1, name: '四年甲班', school_id: 1, teacher_id: 1, grade: 4, is_active: true, created_at: '2026-01-01',
    student_count: 10, pk_human: false, league: false, live_quiz: false, ...overrides,
  };
}

const LocationProbe: React.FC = () => {
  const l = useLocation();
  return <div data-testid="location">{l.pathname + l.search}</div>;
};

function renderAt(url = '/teacher/game-hub') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/teacher/game-hub" element={<TeacherGameHubPage />} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  listMyClassrooms.mockReset();
  panelRendered.mockReset();
});

describe('上課工具 — one class at a time (#4140)', () => {
  beforeEach(() => {
    listMyClassrooms.mockResolvedValue({
      items: [
        classroom({ id: 6, name: '六年甲班', grade: 6, live_quiz: true }),
        classroom({ id: 4, name: '四年甲班', grade: 4, league: true }),
        classroom({ id: 9, name: '舊班', grade: 3, is_active: false }),
      ],
      total: 3,
    });
  });

  it('opens on the lowest-grade active class and shows its 課堂即時', async () => {
    renderAt();
    expect(await screen.findByTestId('live-monitor')).toHaveTextContent('live-4');
    expect(screen.getByRole('region', { name: '課堂即時：四年甲班' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '舊班' })).toBeNull();
  });

  it('?classroom= picks the class; switching updates the URL', async () => {
    renderAt('/teacher/game-hub?classroom=6');
    expect(await screen.findByTestId('live-monitor')).toHaveTextContent('live-6');
    fireEvent.change(screen.getByLabelText('選擇班級'), { target: { value: '4' } });
    await waitFor(() => expect(screen.getByTestId('live-monitor')).toHaveTextContent('live-4'));
  });

  it('shows whether each tool is on for this class', async () => {
    renderAt('/teacher/game-hub?classroom=6');
    await screen.findByTestId('live-monitor');
    const card = (title: string) => screen.getByRole('heading', { name: new RegExp(title) }).closest('div')!.parentElement!;
    expect(card('課堂搶答')).toHaveTextContent('已開啟');
    expect(card('跨班賽季')).toHaveTextContent('未開啟');
    expect(card('班級內 PK')).toHaveTextContent('未開啟');
  });

  it('課堂搶答 opens the host page on this class', async () => {
    renderAt('/teacher/game-hub?classroom=6');
    fireEvent.click(await screen.findByRole('button', { name: '課堂搶答：開始搶答' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/live?classroom=6');
  });

  it('跨班賽季 opens the league page on this class', async () => {
    renderAt('/teacher/game-hub?classroom=4');
    fireEvent.click(await screen.findByRole('button', { name: '跨班賽季：查看排行與邀請' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/league?classroom=4');
  });

  it('does not change switches here — links to 班級設定 instead', async () => {
    renderAt('/teacher/game-hub?classroom=6');
    await screen.findByTestId('live-monitor');
    expect(panelRendered).not.toHaveBeenCalled();
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: '到班級設定開啟' })[0]);
    expect(screen.getByTestId('location')).toHaveTextContent('/teacher/classroom/6?tab=settings');
  });

  it('has no 五人對抗賽／多人對抗賽 entry (#3632 v2: 老師端入口移除)', async () => {
    renderAt();
    await screen.findByTestId('live-monitor');
    expect(screen.queryByText(/對抗賽/)).toBeNull();
  });
});

describe('上課工具 — empty and error states', () => {
  it('offers to create a class when there is none', async () => {
    listMyClassrooms.mockResolvedValue({ items: [], total: 0 });
    renderAt();
    expect(await screen.findByText('還沒有班級')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '建立第一個班' })).toBeInTheDocument();
  });

  it('does not throw while loading', () => {
    listMyClassrooms.mockReturnValue(new Promise(() => {}));
    renderAt();
    expect(screen.getByLabelText('載入中')).toBeInTheDocument();
  });

  it('shows an error with 重試 when the fetch fails', async () => {
    listMyClassrooms.mockRejectedValue(new Error('boom'));
    renderAt();
    expect(await screen.findByRole('alert')).toHaveTextContent('載入班級失敗');
  });
});
