/**
 * Class import through Junyi's consent page — issue #4109.
 *
 * Only `fetch` and the page navigation are faked, so the dialog section, the
 * stored state, the callback page and the API calls are exercised together.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import clientMetadata from '../../../../public/oauth/junyi-client.json';
import AppRoutes from '../../../routes/AppRoutes';
import JunyiClassImportSection from '../JunyiClassImportSection';
import JunyiImportCallbackPage from '../JunyiImportCallbackPage';
import { junyiAuthorizationNavigation } from '../junyiImportAuthorization';

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ token: 'jwt', isAuthenticated: true, isLoading: false }),
}));
vi.mock('../../../components/auth/RouteGuards', () => ({
  PublicOnlyRoute: ({ children }: { children: React.ReactNode }) => children,
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => children,
  StudentClassroomGuard: ({ children }: { children: React.ReactNode }) => children,
  LearningRouteGate: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../../components/layout/AppShell', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  AppShell: ({ children }: { children: React.ReactNode }) => children,
}));

const AUTHORIZE_URL = 'https://junyi.example.test/oauth2/authorize?state=s1';
const CLASS = {
  junyi_class_id: 'c1', class_name: '五年甲班', class_code: 'A', student_count: 2, already_imported: false,
};
const CALLBACK = '/junyi-import-callback?code=one-time&state=s1&iss=https%3A%2F%2Fjunyi.example.test';

type Reply = { status?: number; body: unknown };
let replies: Record<string, Reply[]>;
let sent: { path: string; body: unknown }[];

const reply = (path: string, body: unknown, status = 200) => {
  (replies[path] ??= []).push({ body, status });
};
const sentTo = (path: string) => sent.filter((r) => r.path === path).map((r) => r.body);

let assign: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  replies = {};
  sent = [];
  sessionStorage.clear();
  assign = vi.spyOn(junyiAuthorizationNavigation, 'assign').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url, 'http://localhost').pathname.replace('/api/classrooms/junyi-import/', '');
    sent.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
    const next = replies[path]?.shift();
    if (!next) throw new Error(`unexpected request: ${path}`);
    return new Response(JSON.stringify(next.body), { status: next.status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function leaveForJunyi() {
  reply('classes', { linked: true, authorization_required: true, classes: [] });
  reply('authorization', { authorization_url: AUTHORIZE_URL, pending: 'sealed-pending' });
  render(<JunyiClassImportSection token="jwt" schoolId={7} onImported={() => {}} />);
  await userEvent.click(await screen.findByRole('button', { name: '前往均一授權' }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith(AUTHORIZE_URL));
  cleanup();
}

const openCallback = (url = CALLBACK) =>
  render(
    <React.StrictMode>
      <MemoryRouter initialEntries={[url]}>
        <JunyiImportCallbackPage />
      </MemoryRouter>
    </React.StrictMode>,
  );

describe('Junyi import authorization (#4109)', () => {
  it('goes to Junyi, comes back, imports once, then asks to authorize again', async () => {
    await leaveForJunyi();
    reply('authorization/complete', { classes: [CLASS], import_session: 'sealed-session' });
    reply('import', { added_students: 2, skipped_existing_students: 0, classes_created: 1, classes_reused: 0 });
    openCallback();

    await userEvent.click(await screen.findByRole('checkbox', { name: /五年甲班/ }));
    await userEvent.click(screen.getByRole('button', { name: '匯入' }));

    expect(await screen.findByText(/新增 2 位/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '前往均一授權' })).toBeInTheDocument();
    expect(sentTo('authorization/complete')).toEqual([
      { school_id: 7, pending: 'sealed-pending', code: 'one-time', state: 's1', iss: 'https://junyi.example.test' },
    ]);
    expect(sentTo('import')).toEqual([
      { school_id: 7, junyi_class_ids: ['c1'], import_session: 'sealed-session' },
    ]);
  });

  it('explains a refusal and offers to authorize again', async () => {
    await leaveForJunyi();
    openCallback('/junyi-import-callback?error=access_denied&state=s1');
    expect(await screen.findByRole('alert')).toHaveTextContent('不允許');
    expect(sentTo('authorization/complete')).toEqual([]);

    reply('authorization', { authorization_url: AUTHORIZE_URL, pending: 'sealed-2' });
    await userEvent.click(screen.getByRole('button', { name: '重新前往均一授權' }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
  });

  it('does not send a code that this tab never asked for', async () => {
    openCallback();
    expect(await screen.findByRole('alert')).toHaveTextContent('找不到這次的授權紀錄');
    expect(sent).toEqual([]);
  });

  it('asks to authorize again when the authorization expired before importing', async () => {
    await leaveForJunyi();
    reply('authorization/complete', { classes: [CLASS], import_session: 'sealed-session' });
    reply('import', { detail: '均一授權已失效或超過 10 分鐘，請重新授權後再匯入' }, 409);
    openCallback();
    await userEvent.click(await screen.findByRole('checkbox', { name: /五年甲班/ }));
    await userEvent.click(screen.getByRole('button', { name: '匯入' }));
    expect(await screen.findByText(/超過 10 分鐘/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '前往均一授權' })).toBeInTheDocument();
  });

  it('says so when every class is already imported', async () => {
    await leaveForJunyi();
    reply('authorization/complete', { classes: [{ ...CLASS, already_imported: true }], import_session: null });
    openCallback();
    expect(await screen.findByText(/都已經匯入了/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '匯入' })).not.toBeInTheDocument();
  });

  it('retries with the same authorization when Junyi is unavailable', async () => {
    await leaveForJunyi();
    reply('authorization/complete', { classes: [CLASS], import_session: 'sealed-session' });
    reply('import', { detail: '暫時查不到均一資料，請稍後再試' }, 503);
    openCallback();
    await userEvent.click(await screen.findByRole('checkbox', { name: /五年甲班/ }));
    await userEvent.click(screen.getByRole('button', { name: '匯入' }));
    expect(await screen.findByText(/稍後再試/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /五年甲班/ })).toBeChecked();

    reply('import', { added_students: 2, skipped_existing_students: 0, classes_created: 1, classes_reused: 0 });
    await userEvent.click(screen.getByRole('button', { name: '匯入' }));
    expect(await screen.findByText(/新增 2 位/)).toBeInTheDocument();
    expect(sentTo('import')).toHaveLength(2);
  });

  it('serves every redirect URI published to Junyi', async () => {
    expect(clientMetadata.redirect_uris.length).toBeGreaterThan(0);
    for (const uri of clientMetadata.redirect_uris) {
      render(
        <MemoryRouter initialEntries={[new URL(uri).pathname]}>
          <AppRoutes />
        </MemoryRouter>,
      );
      expect(await screen.findByRole('heading', { name: '匯入均一班級學生' })).toBeInTheDocument();
      cleanup();
    }
  });
});
