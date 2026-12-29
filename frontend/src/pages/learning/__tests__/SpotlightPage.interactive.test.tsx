/** 互動聚光燈接進聚光燈這一步：用哪一版、存什麼、什麼時候可以往下走 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Props {
  initialState?: Record<string, unknown>;
  onChange?: (s: Record<string, unknown>) => void;
  onComplete?: () => void;
}
let props: Props = {};
vi.mock('../../../components/interactive-spotlight/InteractiveSpotlight', () => ({
  default: (p: Props) => {
    props = p;
    return <div data-testid="interactive" />;
  },
}));
vi.mock('../../../components/reading-spotlight/BlockSequenceRenderer', () => ({
  default: (p: Props) => {
    props = p;
    return <div data-testid="classic" />;
  },
}));
const flags = vi.hoisted(() => ({ LESSON_RENDERER_V1: false, INTERACTIVE_SPOTLIGHT: true }));
vi.mock('../../../config/featureFlags', () => flags);

const saveStepProgressPatch = vi.fn();
let stepData: Record<string, unknown> = {};
let story: Record<string, unknown> | null = null;
vi.mock('../../../layouts/LearningLayout', () => ({
  useLearningContext: () => ({
    selectedStory: story,
    handleFinishReadingStrategy: vi.fn(),
    dbSessionId: 1,
    saveStepProgressPatch,
    stepProgressData: { current_step: null, steps_completed: [], step_data: stepData },
  }),
}));

import SpotlightPage from '../SpotlightPage';

const both = {
  id: '1', title: 't', content: [], vocabulary: [{ word: '詞' }],
  spotlightV2: { blocks: [{ type: 'single' }] },
  interactiveSpotlight: { lesson_uid: 'L0001', sections: [] },
};
const page = () => (
  <MemoryRouter>
    <SpotlightPage />
  </MemoryRouter>
);
const nextDisabled = () => screen.getByRole('button', { name: /下一關|下一步|繼續/ }).hasAttribute('disabled');
const saved = () => saveStepProgressPatch.mock.calls.map((c) => c[0] as { stepData: Record<string, unknown>; appendAttempt?: { kind: string } });

beforeEach(() => {
  saveStepProgressPatch.mockReset();
  stepData = {};
  story = both;
  flags.INTERACTIVE_SPOTLIGHT = true;
});
afterEach(cleanup);

describe('SpotlightPage × 互動聚光燈', () => {
  it('有新版就用新版；沒有的課、或開關關掉時用舊版', () => {
    const { unmount } = render(page());
    expect(screen.getByTestId('interactive')).toBeTruthy();
    unmount();

    flags.INTERACTIVE_SPOTLIGHT = false;
    const off = render(page());
    expect(screen.getByTestId('classic')).toBeTruthy();
    off.unmount();

    flags.INTERACTIVE_SPOTLIGHT = true;
    story = { ...both, interactiveSpotlight: undefined };
    render(page());
    expect(screen.getByTestId('classic')).toBeTruthy();
  });

  it('存第一次的對錯，做完記一筆成績，下一關才打開', () => {
    render(page());
    expect(nextDisabled()).toBe(true);
    act(() => props.onChange?.({ renderer: 'spotlight_interactive', feedback: { a: false }, allDone: false }));
    act(() => props.onChange?.({ renderer: 'spotlight_interactive', feedback: { a: true }, allDone: true }));
    act(() => props.onComplete?.());
    expect(saved().at(-1)?.stepData).toMatchObject({ firstFeedback: { a: false }, feedback: { a: true } });
    expect(saved().flatMap((c) => c.appendAttempt ?? [])).toEqual([expect.objectContaining({ kind: 'first', correct: 0, total: 1 })]);
    expect(nextDisabled()).toBe(false);
  });

  it('舊版做完的學生：題目從頭開始、對錯不混用，但不會被擋住', () => {
    stepData = {
      spotlight: { renderer: 'spotlight_v2', allDone: true, firstFeedback: { old: false }, feedback: { old: true }, attempts: [{ kind: 'first', correct: 1, total: 2, at: 'x' }] },
    };
    render(page());
    expect(props.initialState).not.toHaveProperty('feedback');
    expect(nextDisabled()).toBe(false);
    act(() => props.onChange?.({ renderer: 'spotlight_interactive', feedback: { a: true }, allDone: false }));
    expect(saved().at(-1)?.stepData.firstFeedback).toEqual({ a: true });
  });

  it('課文比頁面晚載到，也讀得到存檔', () => {
    stepData = { spotlight: { renderer: 'spotlight_interactive', items: { a: { st: 'solo' } }, allDone: true } };
    story = null;
    const { rerender } = render(page());
    story = both;
    rerender(page());
    expect(props.initialState).toMatchObject({ items: { a: { st: 'solo' } } });
    expect(nextDisabled()).toBe(false);
  });
});
