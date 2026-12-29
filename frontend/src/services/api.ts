import type { TeacherWordSearchSource } from '../components/reading-steps/wordSearchGrid';
/**
 * api.ts — Core session utilities and story fetch APIs.
 *
 * Issue #646: God-object split. Domain-specific APIs have been moved:
 *   - learningApi.ts  — comprehension chat, reading eval, AI analysis, dialogue, exit ticket
 *   - progressApi.ts  — error patterns, vocab recs, student progress
 *   - parentApi.ts    — parent portal (invite codes, linked children)
 *   - gamificationApi.ts — gamification + get* aliases
 *
 * This file keeps: SessionExpiredError, session localStorage helpers,
 * fetchStories, fetchStory.
 */

import type {
  Story,
  ClassicalTextContent,
  ModernTranslationContent,
  ClassicalWordMatchingContent,
  ClassicalSentenceMatchingContent,
  ClassicalSelfChallengeContent,
  IntroGuideContent,
  GoalBoxContent,
  SelfCheckBeforeReadingContent,
  WritingPracticeContent,
  MultiTextPart,
  CrossTextBannerContent,
  KeypointsFollowupQuestionsContent,
} from '../types';
import { camelizeKeys } from '../schema/camelize';
import { LessonSchema } from '../schema/lessonContent';
import { API_BASE } from './apiConfig';
import { authToken } from '../utils/storage';
import { ASSET_BASE } from '../config/assetBase';
import { stepSequenceFromManifest } from '../config/stepConfig';
import type { ManifestSection } from '../config/stepConfig';
import { scopeDetailToRound } from '../config/roundScope';

const inFlightStoryById = new Map<string, Promise<Story>>();

/**
 * Resolve a same-origin-relative "/assets/..." URL (thumbnail_url,
 * worksheet_pdf_url, worksheet_docx_url — issue #2486) onto ASSET_BASE.
 *
 * The backend always returns these as relative paths. That's correct when
 * the frontend is served through the Firebase Hosting `/assets/**` rewrite
 * (ASSET_BASE === "", stays relative) — but when the frontend and backend
 * are on different origins (Cloud Run direct-serve, PR previews, local dev),
 * a bare "/assets/..." resolves against the FRONTEND's own origin, which has
 * no such route and silently falls back to the SPA shell (broken <img>,
 * found via real-browser QA on the #2486 PR preview). ASSET_BASE already
 * encodes the correct origin for whichever deploy shape is active, so this
 * is the single choke point every consumer (Intro.tsx, StoryCard.tsx, ...)
 * goes through instead of each hand-rolling origin resolution.
 */
function resolveAssetUrl(url: string): string;
function resolveAssetUrl(url: string | null | undefined): string | undefined;
function resolveAssetUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('/assets/')) {
    return `${ASSET_BASE}${url.slice('/assets'.length)}`;
  }
  return url; // already absolute (or some other shape) — leave unchanged
}

export class SessionExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

// --- Stories API response types ---

interface ApiStoryIntro {
  author: string;
  background: string;
}

interface ApiVocabItem {
  word: string;
  definition: string;
}

interface ApiStoryListItem {
  id: number;
  lesson_number: number;
  title: string;
  grade: string;   // "4".."9" / 文言文 / 品格教育
  grade_code: string;
  genre: string;
  category: string;
  char_count: number;
  // 印在學習單正文上的課文層內容（#3277）。這幾欄從 #2736 起就在 yml 裡，
  // 但服務端沒宣告 → 送不出去 → 前端也就沒人接。兩邊一起補。
  source_line?: string | null;
  inline_table?: Record<string, unknown> | null;
  inline_tables?: unknown[] | null;
  comparison_table?: Record<string, unknown> | null;
  summary_table?: Record<string, unknown> | null;
  underlined_terms?: string[] | null;
  thumbnail_url: string;
  reading_strategy: string | null;
  reading_strategy_explained?: string | null;
  intro: ApiStoryIntro;
}

interface ApiStoryDetail extends ApiStoryListItem {
  /** #3218：課號。用來抓這一課的逐字注音對照表。後端 StoryDetail 才有，列表沒有 */
  lesson_uid?: string | null;
  paragraphs: string[];
  vocabulary: ApiVocabItem[] | null;
  // New-format items (5/1 curriculum batch) use context_before/context_after instead of sentence.
  // Both schemas coexist; normalization in apiDetailToStory filters to legacy-format only (#1563).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fill_in_blank: Array<Record<string, any>> | null;
  multiple_choice: Array<{ question: string; options: string[]; answer: string | null;
    explanation: string | null; material_table?: Record<string, unknown> | null;
    option_images?: (string | null)[] | null;
    option_explanations?: string[] | null; evidence_sentence?: string | null;
    evidence_paragraph?: string | null }> | null;
  vocab_bank: Record<string, string> | null;
  knowledge_video_url: string | null;
  // Full video list (#1683). null for legacy lessons without video_links field.
  video_links: { title: string; url: string }[] | null;
  reading_benchmark: { levels: { threshold: string; feedback: string }[] } | null;
  // 重點朗讀指定段 (#2559)。null → 前端唸全文 fallback。
  key_reading: { passage: string; start_text: string | null; extent_chars: number | null; source: string | null } | null;
  text_type: string;
  source_file: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  strategy_exercise: Record<string, any> | any[] | null;  // list for multi-exercise lessons (G7 圖文整合, #1390)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  spotlight_v2?: Record<string, any> | null;
  interactive_spotlight?: Story['interactiveSpotlight'] | null;
  // Schema-driven step composition (#1374)
  step_sequence: string[] | null;
  // Plugin-pattern dispatch fields (#1404 / #1341)
  layout_mode?: 'standard' | 'graphic-text' | 'graphic-chart';
  reading_strategy_type?: string;
  images?: Array<{ filename: string; size_bytes: number; image_hash: string; content_type: string; caption?: string; figure_label?: string }>;
  // 學習單 section order + intro metadata (#1434)
  manifest_sections?: ManifestSection[] | null;
  /** 一課多篇時，各篇（以課文 slug 為 key）各模組的內容（#2916）。 */
  repeat_rounds?: Record<string, Record<string, unknown>> | null;
  worksheet_intro?: {
    step_label?: string;
    target_strategy?: string;
    instructions?: string[];
    level_label?: string;
    lesson_label?: string;
    authors?: string;
  } | null;
  // Lesson intro (#1443, refined by #1598)
  lesson_intro?: {
    source: 'docx_explanation' | 'docx_guide' | 'excel';
    text: string;
    course_intro?: string;
    course_intro_source?: string;
    unit_topic?: string;
    strategy_title?: string;
  } | null;
  // 紙本學習單 PDF URL (#1444) — null when no matching PDF exists
  worksheet_pdf_url?: string | null;
  // Direct docx URL when soffice PDF conversion is broken (#2073)
  worksheet_docx_url?: string | null;
  // Role-gated teacher/student worksheet download availability (#3276)
  worksheet_available?: { student: boolean; teacher: boolean } | null;
  // 紙本表格 HTML render (#1685) — null when lesson has no extracted tables
  tables?: Array<{
    id: string;
    title: string;
    headers: string[];
    rows: Array<{ cells: string[]; section?: string }>;
    section_label_col?: string;
    notes?: string[];
  }> | null;
  // Typed lesson_content contract (閱讀聚光燈 EDD, DARK — handoff §4-#2). snake_case dict
  // straight from pydantic model_dump; null when the backend flag is OFF or no source.
  // Parsed in apiDetailToStory via camelizeKeys + LessonSchema.safeParse (fail-safe).
  lesson_content?: Record<string, unknown> | null;
  // 文言文專屬模組 (#2752) — null for every non-文言文 lesson.
  vocab_review?: TeacherWordSearchSource | null;
  classical_text?: ClassicalTextContent | null;
  modern_translation?: ModernTranslationContent | null;
  word_matching?: ClassicalWordMatchingContent | null;
  sentence_matching?: ClassicalSentenceMatchingContent | null;
  self_challenge?: ClassicalSelfChallengeContent | null;
  intro_guide?: IntroGuideContent | null;
  // 一般課也有的無編號元素 (#2752 Phase 2) — null for lessons without one.
  goal_box?: GoalBoxContent | null;
  self_check_before_reading?: SelfCheckBeforeReadingContent | null;
  writing_practice?: WritingPracticeContent | null;
  multi_text_parts?: MultiTextPart[] | null;
  cross_text_banner?: CrossTextBannerContent | null;
  keypoints_followup_questions?: KeypointsFollowupQuestionsContent | null;
}

interface ApiStoryListResponse {
  stories: ApiStoryListItem[];
  total: number;
  grades: string[];
}

function apiListItemToStory(item: ApiStoryListItem): Story {
  return {
    id: String(item.lesson_number),
    title: item.title,
    level: item.grade,
    content: [],
    thumbnail: resolveAssetUrl(item.thumbnail_url),
    category: item.category as Story['category'],
    filename: '',
    intro: item.intro,
    grade: item.grade,
    genre: item.genre,
    readingStrategy: item.reading_strategy ?? undefined,
    readingStrategyExplained: item.reading_strategy_explained ?? undefined,
    charCount: item.char_count,
  };
}

/**
 * 這一步該看到的 story（#2916）。
 *
 * 一課印了好幾篇課文時，`key-passage-reading#9a7x4` 是第 2 篇的念順順。
 * 不換的話三篇都會渲染頂層的 `key_reading`（＝第 1 篇）——
 * **有段落、會唸、不報錯，只是唸錯篇**，畫面上看不出來。
 *
 * 單篇課、跨篇的節、以及沒有 `#slug` 的步驟一律原封不動回傳同一個物件。
 */
export function storyForStep(story: Story | null, stepKey: string): Story | null {
  if (!story) return story;
  const detail = (story as Story & { __detail?: ApiStoryDetail }).__detail;
  if (!detail) return story;
  const scoped = scopeDetailToRound(
    detail as unknown as Record<string, unknown>,
    story.manifestSections,
    stepKey,
  );
  if (scoped === (detail as unknown as Record<string, unknown>)) return story;
  return apiDetailToStory(scoped as unknown as ApiStoryDetail);
}

function apiDetailToStory(detail: ApiStoryDetail): Story {
  return {
    id: String(detail.lesson_number),
    // #3218：⛔ 這一行少了的話整條注音查表路徑會**靜靜死掉** ——
    // `story.lessonUid` 永遠 undefined → `useLessonZhuyin` 不 fetch → 回去走
    // fallback 自己算，而畫面上看不出任何異常（單元測試直接呼叫
    // `loadLessonZhuyin('L0001')` 會綠，因為它繞過這個映射）。
    lessonUid: detail.lesson_uid ?? undefined,
    title: detail.title,
    level: detail.grade,
    content: detail.paragraphs,
    thumbnail: resolveAssetUrl(detail.thumbnail_url),
    category: detail.category as Story['category'],
    filename: detail.source_file,
    intro: detail.intro,
    grade: detail.grade,
    genre: detail.genre,
    readingStrategy: detail.reading_strategy ?? undefined,
    readingStrategyExplained: detail.reading_strategy_explained ?? undefined,
    vocabulary: detail.vocabulary ?? undefined,
    charCount: detail.char_count,
    sourceLine: detail.source_line ?? undefined,
    inlineTable: detail.inline_table ?? undefined,
    inlineTables: detail.inline_tables ?? undefined,
    comparisonTable: detail.comparison_table ?? undefined,
    summaryTable: detail.summary_table ?? undefined,
    underlinedTerms: detail.underlined_terms ?? undefined,
    readingBenchmark: detail.reading_benchmark ?? undefined,
    keyReading: detail.key_reading
      ? {
          passage: detail.key_reading.passage,
          startText: detail.key_reading.start_text ?? undefined,
          extentChars: detail.key_reading.extent_chars ?? undefined,
          source: detail.key_reading.source ?? undefined,
        }
      : undefined,
    // Filter to legacy-format items only.
    // Two fill_in_blank schemas coexist (#1559, #1563):
    //   Legacy: { sentence, answer: "A" } — answer is a vocab_bank letter code.
    //   New-format (5/1 batch): { id, context_before, context_after, answer: "模仿雞叫" }
    //     answer is freetext (strategy cloze), NOT a vocab_bank letter code.
    //
    // lesson_loader.py _normalize_fill_in_blank_item() synthesizes `sentence` for
    // new-format items and tags both schemas with `_schema` ("legacy" | "context_fill").
    //
    // FillInBlankExercise requires legacy format: answer must match a vocab_bank key.
    // New-format items cause a broken exercise (no answer ever matches) or crash on
    // `.sentence` access when normalization is absent. Drop them here so
    // VocabApplication.hasData returns false → NoDataFallback renders.
    // When a cloze exercise component is built for new-format, remove this filter.
    fillInBlank: detail.fill_in_blank
      ? detail.fill_in_blank.filter((item) =>
          item['_schema'] === 'legacy' || typeof item['sentence'] === 'string' && !('context_before' in item)
        ) as Array<{
            sentence: string;
            answer: string;
            options?: Record<string, string>;
            /** 一題多正解時後端送的字母集合（含主答案），見 lessonContentAdapter。 */
            accepted_answers?: string[];
          }>
      : undefined,
    multipleChoice: detail.multiple_choice?.map((q) => ({
      ...q,
      option_images: q.option_images?.map((img) => (img ? resolveAssetUrl(img) : null)) ?? q.option_images,
    })) ?? undefined,
    vocabBank: detail.vocab_bank ?? undefined,
    knowledgeVideoUrl: detail.knowledge_video_url ?? undefined,
    videoLinks: detail.video_links ?? undefined,
    strategyExercise: detail.strategy_exercise ?? undefined,
    spotlightV2: detail.spotlight_v2 ?? undefined,
    interactiveSpotlight: detail.interactive_spotlight ?? undefined,
    // Step order source of truth: an explicit YAML step_sequence wins; otherwise
    // derive the sequence from the printed worksheet's section order so the online
    // flow matches each lesson's actual 學習單 (5/1「學習步驟動態對應學習單」).
    stepSequence:
      detail.step_sequence
      ?? stepSequenceFromManifest(detail.manifest_sections)
      ?? undefined,
    manifestSections: detail.manifest_sections ?? undefined,
    // 原始 detail 留著：切到別篇的步驟時要用它重新對應一次（見 storyForStep）。
    // 存原始的、不存已對應的，是為了讓對應邏輯只有一份。
    __detail: detail,
    worksheetIntro: detail.worksheet_intro ?? undefined,
    lessonIntro: detail.lesson_intro ?? undefined,
    worksheetPdfUrl: resolveAssetUrl(detail.worksheet_pdf_url),
    worksheetDocxUrl: resolveAssetUrl(detail.worksheet_docx_url),
    worksheetAvailable: detail.worksheet_available ?? undefined,
    tables: detail.tables ?? undefined,
    // Plugin-pattern dispatch fields (#1404 / #1341):
    layout_mode: (detail.layout_mode as Story['layout_mode']) ?? 'standard',
    reading_strategy_type: detail.reading_strategy_type ?? 'general',
    images: detail.images ?? [],
    lesson_code: detail.grade_code ?? '',
    paragraphs: detail.paragraphs,
    // Typed lesson_content contract (閱讀聚光燈 EDD, DARK). Backend sends snake_case (or
    // null when its flag is OFF); camelize + zod-parse into the typed Lesson the unified
    // renderer wants. safeParse (never throws): on drift/half-shape → undefined, so the
    // pages fall back to the storyToLesson stopgap instead of white-screening.
    lessonContent: (() => {
      if (!detail.lesson_content) return undefined;
      const parsed = LessonSchema.safeParse(camelizeKeys(detail.lesson_content));
      if (!parsed.success) {
        if (import.meta.env.DEV) {
          console.warn('lesson_content safeParse failed; falling back to storyToLesson', parsed.error);
        }
        return undefined;
      }
      return parsed.data;
    })(),
    // 文言文專屬模組 (#2752) — undefined for every non-文言文 lesson (matches
    // the `undefined`-means-absent convention every other optional field here uses).
    vocabReview: detail.vocab_review ?? undefined,
    classicalText: detail.classical_text ?? undefined,
    modernTranslation: detail.modern_translation ?? undefined,
    wordMatching: detail.word_matching ?? undefined,
    sentenceMatching: detail.sentence_matching ?? undefined,
    selfChallenge: detail.self_challenge ?? undefined,
    introGuide: detail.intro_guide ?? undefined,
    goalBox: detail.goal_box ?? undefined,
    selfCheckBeforeReading: detail.self_check_before_reading ?? undefined,
    writingPractice: detail.writing_practice ?? undefined,
    multiTextParts: detail.multi_text_parts ?? undefined,
    crossTextBanner: detail.cross_text_banner ?? undefined,
    keypointsFollowupQuestions: detail.keypoints_followup_questions ?? undefined,
  };
}

export async function fetchStories(token?: string): Promise<{ stories: Story[]; total: number; grades: string[] }> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  // Bounded content (~270 lessons): fetch all in one request so client-side
  // grade/search filter responds instantly without re-querying the API.
  const res = await fetch(`${API_BASE}/api/stories?page_size=300`, { headers });
  if (!res.ok) throw new Error(`fetchStories failed: ${res.status}`);
  const data: ApiStoryListResponse = await res.json();
  return {
    stories: data.stories.map(apiListItemToStory),
    total: data.total,
    grades: data.grades,
  };
}

/**
 * Build the role-gated worksheet download URL (#3276). Callers must fetch
 * this with an Authorization header (see downloadAuthenticatedFile) — unlike
 * worksheetDocxUrl/worksheetPdfUrl above, this endpoint requires auth and
 * will 403 a non-teacher-tier token for `version: 'teacher'`.
 */
export function worksheetDownloadUrl(lessonUid: string, version: 'student' | 'teacher'): string {
  return `${API_BASE}/api/lessons/${encodeURIComponent(lessonUid)}/worksheet/${version}`;
}

export async function fetchStory(id: string): Promise<Story> {
  const existing = inFlightStoryById.get(id);
  if (existing) {
    return existing;
  }

  const request = (async () => {
    // #3555: the detail only carries multiple-choice answers for a logged-in
    // caller, and the student renderers grade locally from them.
    const res = await fetch(`${API_BASE}/api/stories/${id}`, { headers: authToken.authHeader() });
    if (!res.ok) throw new Error(`fetchStory failed: ${res.status}`);
    const data: ApiStoryDetail = await res.json();
    return apiDetailToStory(data);
  })();

  inFlightStoryById.set(id, request);
  try {
    return await request;
  } finally {
    inFlightStoryById.delete(id);
  }
}

export async function createLearningSession(payload: {
  studentId: string;
  storyId: string;
}) {
  const res = await fetch(`${API_BASE}/api/learning-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`createLearningSession failed: ${res.status}`);
  return res.json();
}

// --- Session Resume API ---

export interface SessionStatusResponse {
  id: number;
  story_slug: string | null;
  current_step: number;
  status: string;
  is_resumable: boolean;
  is_completed: boolean;
  started_at: string;
  completed_at: string | null;
}

export async function getSessionStatus(
  sessionId: number,
  token: string,
): Promise<SessionStatusResponse> {
  const res = await fetch(`${API_BASE}/api/learning/sessions/${sessionId}/status`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) throw new Error('Session not found');
  if (res.status === 403) throw new Error('Not your session');
  if (!res.ok) throw new Error(`getSessionStatus failed: ${res.status}`);
  return res.json();
}

// --- Active Session localStorage helpers ---

export interface ActiveSessionRecord {
  sessionId: number;
  storyId: string;
  currentStep: number;
  timestamp: number;
}

const ACTIVE_SESSION_KEY_PREFIX = 'lingoleap-active-session-';

export function saveActiveSession(userId: string, record: ActiveSessionRecord): void {
  try {
    localStorage.setItem(
      `${ACTIVE_SESSION_KEY_PREFIX}${userId}`,
      JSON.stringify(record),
    );
  } catch {
    // localStorage unavailable (e.g. private browsing) — ignore silently
  }
}

export function loadActiveSession(userId: string): ActiveSessionRecord | null {
  try {
    const raw = localStorage.getItem(`${ACTIVE_SESSION_KEY_PREFIX}${userId}`);
    if (!raw) return null;
    return JSON.parse(raw) as ActiveSessionRecord;
  } catch {
    return null;
  }
}

export function clearActiveSession(userId: string): void {
  try {
    localStorage.removeItem(`${ACTIVE_SESSION_KEY_PREFIX}${userId}`);
  } catch {
    // ignore
  }
}
