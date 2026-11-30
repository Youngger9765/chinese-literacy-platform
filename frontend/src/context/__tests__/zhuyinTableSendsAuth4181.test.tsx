/**
 * #4181：後端對沒登入的人只給「課文」的注音，習題的注音要登入身分才給。
 * 所以前端抓逐課注音表一定要帶 token；token 晚到（重新整理後還原登入）要重抓。
 * 少了這一條，登入學生會被當訪客，習題裡的破音字改走字型預設讀音 = 標錯。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import React from 'react';
import { ZhuyinProvider, useZhuyin } from '../ZhuyinContext';
import { AuthContext } from '../../contexts/AuthContext';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const poyin = JSON.parse(readFileSync(resolve(__dirname, '../../../public/data/poyin_db.json'), 'utf8'));
let zhuyinCalls: Array<{ url: string; auth: string | undefined }> = [];

beforeEach(() => {
  zhuyinCalls = [];
  localStorage.setItem('zhuyin_mode_v2', 'all');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('poyin_db')) return { ok: true, json: async () => poyin } as Response;
    if (u.includes('/zhuyin')) {
      const h = (init?.headers ?? {}) as Record<string, string>;
      zhuyinCalls.push({ url: u, auth: h.Authorization });
      return { ok: true, json: async () => ({ texts: [], hard: '' }) } as Response;
    }
    return { ok: false, status: 404 } as Response;
  }));
});

const authValue = (token: string | null) =>
  ({ token, user: token ? { id: 7 } : null } as unknown as React.ContextType<typeof AuthContext>);

function mount(token: string | null) {
  let tok = token;
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <AuthContext.Provider value={authValue(tok)}>
      <ZhuyinProvider>{children}</ZhuyinProvider>
    </AuthContext.Provider>
  );
  const view = renderHook(() => useZhuyin(), { wrapper: Wrapper });
  return { view, setToken: (t: string | null) => { tok = t; view.rerender(); } };
}

describe('#4181 注音表要帶登入身分', () => {
  it('登入時抓表會帶 Authorization', async () => {
    const { view } = mount('tok-abc');
    await act(async () => { await view.result.current.loadLessonZhuyin('L0001'); });
    expect(zhuyinCalls.at(-1)?.auth).toBe('Bearer tok-abc');
  });

  it('沒登入時不帶（訪客頁照舊）', async () => {
    const { view } = mount(null);
    await act(async () => { await view.result.current.loadLessonZhuyin('L0001'); });
    expect(zhuyinCalls.at(-1)?.auth).toBeUndefined();
  });

  it('token 晚於課程載入才就緒 → 自動重抓並帶身分', async () => {
    const { view, setToken } = mount(null);
    await act(async () => { await view.result.current.loadLessonZhuyin('L0001'); });
    expect(zhuyinCalls.at(-1)?.auth).toBeUndefined();
    await act(async () => { setToken('tok-late'); });
    await waitFor(() => expect(zhuyinCalls.at(-1)?.auth).toBe('Bearer tok-late'));
  });
});
