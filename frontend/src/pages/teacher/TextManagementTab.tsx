import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import {
  getClassroomTexts,
  assignText,
  unassignText,
  listStoryTags,
  ClassroomTextItem,
  TeacherApiError,
  StoryTagData,
} from '../../services/teacherApi';
import { fetchStories } from '../../services/api';
import type { Story } from '../../types';
import StoryTagEditor from '../../components/teacher/StoryTagEditor';

const DIFFICULTY_LABEL: Record<string, { label: string; className: string }> = {
  easy: { label: '入門', className: 'bg-green-100 text-green-700' },
  medium: { label: '中階', className: 'bg-yellow-100 text-yellow-700' },
  hard: { label: '進階', className: 'bg-red-100 text-red-700' },
};

interface TextManagementTabProps {
  classroomId: number;
}

/**
 * #4140: this is a class's self-study shelf (課文庫 → 班級自學書架). Its
 * actions say 「上架」, not 「指派」 — 「指派課文」 next to 「指派任務」 was the
 * step teachers mixed up most (see the help page's gotcha): only a task
 * creates work students must hand in.
 */
const TextManagementTab: React.FC<TextManagementTabProps> = ({ classroomId }) => {
  const { token } = useAuth();

  // Assigned texts
  const [assignedTexts, setAssignedTexts] = useState<ClassroomTextItem[]>([]);
  const [isLoadingTexts, setIsLoadingTexts] = useState(true);
  const [textsError, setTextsError] = useState('');

  // All available stories
  const [allStories, setAllStories] = useState<Story[]>([]);
  const [isLoadingStories, setIsLoadingStories] = useState(false);
  const [storiesError, setStoriesError] = useState<string | null>(null);

  // Assign flow
  const [showAssignSelector, setShowAssignSelector] = useState(false);
  const [assigningTextId, setAssigningTextId] = useState<string | null>(null);

  // Unassign flow
  const [confirmUnassignId, setConfirmUnassignId] = useState<string | null>(null);
  const [unassigningTextId, setUnassigningTextId] = useState<string | null>(null);

  // Tag editor
  const [tagEditorStory, setTagEditorStory] = useState<{ ref: string; title: string } | null>(null);
  const [storyTagMap, setStoryTagMap] = useState<Record<string, StoryTagData>>({});

  const loadTexts = useCallback(async () => {
    if (!token) return;
    setIsLoadingTexts(true);
    setTextsError('');
    try {
      const data = await getClassroomTexts(token, classroomId);
      setAssignedTexts(data);
    } catch (err) {
      if (err instanceof TeacherApiError) {
        setTextsError(err.message);
      } else {
        setTextsError('無法載入課文列表');
      }
    } finally {
      setIsLoadingTexts(false);
    }
  }, [token, classroomId]);

  const loadStories = useCallback(async () => {
    if (allStories.length > 0) return; // already loaded
    setIsLoadingStories(true);
    setStoriesError(null);
    try {
      const data = await fetchStories();
      setAllStories(data.stories);
    } catch (err) {
      setStoriesError(err instanceof Error ? err.message : '無法載入課文列表');
    } finally {
      setIsLoadingStories(false);
    }
  }, [allStories.length]);

  useEffect(() => {
    loadTexts();
  }, [loadTexts]);

  // Load existing story tags on mount
  useEffect(() => {
    if (!token) return;
    listStoryTags(token)
      .then((tags) => {
        const map: Record<string, StoryTagData> = {};
        for (const tag of tags) {
          map[tag.story_ref] = tag;
        }
        setStoryTagMap(map);
      })
      .catch(() => {
        // silent — tags are supplementary
      });
  }, [token]);

  // Filter out already-assigned stories
  const assignedTextIds = useMemo(
    () => new Set(assignedTexts.map((t) => t.text_id)),
    [assignedTexts],
  );

  const availableStories = useMemo(
    () => allStories.filter((s) => !assignedTextIds.has(s.id)),
    [allStories, assignedTextIds],
  );

  const handleOpenAssignSelector = () => {
    setShowAssignSelector(true);
    loadStories();
  };

  const handleCloseAssignSelector = () => {
    setShowAssignSelector(false);
  };

  const handleAssign = async (textId: string) => {
    if (!token) return;
    setAssigningTextId(textId);
    try {
      // All stories in this list are platform YAML content — copyright_confirmed is
      // always true for internal content. User confirmation is only needed for
      // teacher-uploaded texts (managed via MyTextsTab). See issue #1983.
      const newItem = await assignText(token, classroomId, textId, true);
      setAssignedTexts((prev) => [...prev, newItem]);
    } catch (err) {
      if (err instanceof TeacherApiError) {
        setTextsError(err.message);
      } else {
        setTextsError('上架課文失敗');
      }
    } finally {
      setAssigningTextId(null);
    }
  };

  const handleUnassign = async (textId: string) => {
    if (!token) return;

    // First click: show confirmation
    if (confirmUnassignId !== textId) {
      setConfirmUnassignId(textId);
      return;
    }

    // Second click: confirmed
    setUnassigningTextId(textId);
    try {
      await unassignText(token, classroomId, textId);
      setAssignedTexts((prev) => prev.filter((t) => t.text_id !== textId));
      setConfirmUnassignId(null);
    } catch (err) {
      if (err instanceof TeacherApiError) {
        setTextsError(err.message);
      } else {
        setTextsError('移除課文失敗');
      }
    } finally {
      setUnassigningTextId(null);
    }
  };

  const formatDate = (dateStr: string): string =>
    new Date(dateStr).toLocaleDateString('zh-TW', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });

  if (isLoadingTexts) {
    return (
      <div className="p-5 space-y-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex gap-4">
            <div className="h-4 bg-gray-200 animate-pulse rounded-sm w-1/3" />
            <div className="h-4 bg-gray-200 animate-pulse rounded-sm w-1/4" />
            <div className="h-4 bg-gray-200 animate-pulse rounded-sm w-1/6" />
          </div>
        ))}
      </div>
    );
  }

  if (textsError && assignedTexts.length === 0) {
    return (
      <div className="p-5">
        <div className="text-center py-6 bg-red-50 rounded-lg border border-red-200">
          <p className="text-red-700 text-sm">{textsError}</p>
          <button
            onClick={loadTexts}
            className="mt-2 text-sm text-red-600 underline hover:text-red-800 cursor-pointer"
          >
            重試
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Inline error */}
      {textsError && (
        <div className="mx-5 mt-5 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3">
          {textsError}
          <button onClick={() => setTextsError('')} className="ml-2 underline cursor-pointer">
            關閉
          </button>
        </div>
      )}

      {/* Assign button row */}
      <div className="p-5 border-b border-gray-100 flex items-center justify-between">
        <span className="text-sm text-gray-500">
          書架上有 {assignedTexts.length} 篇課文
        </span>
        {!showAssignSelector && (
          <button
            onClick={handleOpenAssignSelector}
            /* Issue #4005: Junyi blue (#4990E2), same assign-action token as
               AssignmentsPanel.tsx's 建立任務 button (#3989) — not the app's
               indigo accent. */
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#2A73C2] hover:bg-[#2668B0] text-white text-sm font-medium transition-colors cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
            上架課文
          </button>
        )}
      </div>

      {/* Assign selector */}
      {showAssignSelector && (
        <div className="p-5 border-b border-gray-100 bg-gray-50/50">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-bold text-gray-900">選擇要上架的課文</h4>
            <button
              onClick={handleCloseAssignSelector}
              className="text-sm text-gray-500 hover:text-gray-700 cursor-pointer"
            >
              關閉
            </button>
          </div>

          {isLoadingStories ? (
            <div className="flex items-center gap-2 py-4">
              <div className="w-3 h-3 border-2 border-gray-300 border-t-transparent rounded-full animate-spin" />
              <span className="text-xs text-gray-400">載入課文列表...</span>
            </div>
          ) : storiesError ? (
            <div className="flex items-center gap-2 py-2 px-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              <span>載入課文失敗：{storiesError}</span>
              <button
                type="button"
                onClick={() => { setStoriesError(null); setAllStories([]); loadStories(); }}
                className="ml-auto text-xs underline hover:no-underline"
              >
                重試
              </button>
            </div>
          ) : availableStories.length === 0 ? (
            <p className="text-xs text-gray-400 py-4">所有課文都已上架</p>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y divide-gray-100 border border-gray-200 rounded-lg bg-white">
              {availableStories.map((story) => (
                <div key={story.id} className="px-4 py-2.5 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-gray-900">{story.title}</p>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <p className="text-xs text-gray-500">
                        {story.grade ? `${story.grade} 年級` : ''}
                        {story.genre ? ` / ${story.genre}` : ''}
                        {story.charCount ? ` / ${story.charCount} 字` : ''}
                      </p>
                      {/* Platform badge — all stories here are internal YAML content (#1983) */}
                      <span className="text-xs bg-blue-50 text-blue-600 border border-blue-100 px-1.5 py-0.5 rounded-sm shrink-0">
                        平台教材
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => handleAssign(story.id)}
                    disabled={assigningTextId === story.id}
                    className="px-3 py-1 rounded-md bg-[#2A73C2] hover:bg-[#2668B0] text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                  >
                    {assigningTextId === story.id ? '上架中...' : '上架'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* #3074 ③：說清楚「我來試做」是誰在做 —— 老師最怕的是動到學生的東西 */}
      {assignedTexts.length > 0 && (
        <p className="px-5 pt-3 text-xs text-gray-500">
          「我來試做」會以你自己的帳號進入該課，作答不會寫進學生的學習紀錄，也不會出現在班級統計。
        </p>
      )}

      {/* Assigned text list */}
      {assignedTexts.length === 0 ? (
        <div className="p-8 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 bg-[#19A696]/10 rounded-xl mb-3">
            <svg className="w-6 h-6 text-[#11806F]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25" />
            </svg>
          </div>
          <p className="text-sm font-medium text-gray-700 mb-1">書架上還沒有課文</p>
          <p className="text-xs text-gray-500">點選「上架課文」，學生就能在自學圖書館看到</p>
        </div>
      ) : (
        <>
        <div className="divide-y divide-gray-100">
          {assignedTexts.map((text) => {
            const tagData = storyTagMap[text.text_id];
            return (
              <div key={text.text_id} className="px-5 py-3 flex items-start justify-between group gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900 truncate">{text.title}</p>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                    <span className="text-xs text-gray-400">上架於 {formatDate(text.assigned_at)}</span>
                    {tagData?.difficulty_level && DIFFICULTY_LABEL[tagData.difficulty_level] && (
                      <span className={`text-xs font-medium px-1.5 py-0.5 rounded-sm ${DIFFICULTY_LABEL[tagData.difficulty_level].className}`}>
                        {DIFFICULTY_LABEL[tagData.difficulty_level].label}
                      </span>
                    )}
                    {tagData?.custom_tags?.map((tag) => (
                      <span key={tag} className="text-xs bg-blue-50 text-blue-600 border border-blue-100 px-1.5 py-0.5 rounded-sm">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {/* #3074 ①：老師要能實際操作看看，不是只能看學生紀錄。
                      用老師自己的帳號進學習流程 —— 寫入落在他自己身上，
                      不碰任何真小孩的紀錄；班級統計走 ClassroomStudent 註冊列
                      取人，老師不在裡面，所以試做資料進不了統計。 */}
                  <a
                    href={`/learn/${text.text_id}/lesson-intro`}
                    className="px-2 py-0.5 rounded-sm text-xs font-medium text-[#11806F] hover:bg-[#19A696]/10 transition-colors cursor-pointer shrink-0"
                    title="以你自己的帳號實際操作這一課"
                  >
                    我來試做
                  </a>
                  <button
                    onClick={() => setTagEditorStory({ ref: text.text_id, title: text.title })}
                    className="px-2 py-0.5 rounded-sm text-xs text-gray-400 hover:text-blue-600 hover:bg-blue-50 opacity-0 group-hover:opacity-100 transition-all cursor-pointer"
                    title="設定標籤"
                  >
                    標籤
                  </button>
                  {confirmUnassignId === text.text_id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => handleUnassign(text.text_id)}
                        disabled={unassigningTextId === text.text_id}
                        className="px-2 py-0.5 rounded-sm text-xs font-medium bg-red-100 text-red-700 hover:bg-red-200 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {unassigningTextId === text.text_id ? '移除中...' : '確認移除'}
                      </button>
                      <button
                        onClick={() => setConfirmUnassignId(null)}
                        className="px-2 py-0.5 rounded-sm text-xs text-gray-500 hover:text-gray-700 cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => handleUnassign(text.text_id)}
                      className="px-2 py-0.5 rounded-sm text-xs text-gray-400 hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition-all cursor-pointer"
                    >
                      移除
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {tagEditorStory && (
          <StoryTagEditor
            storyRef={tagEditorStory.ref}
            storyTitle={tagEditorStory.title}
            onClose={() => setTagEditorStory(null)}
            onSaved={(data) => {
              setStoryTagMap((prev) => ({ ...prev, [tagEditorStory.ref]: data }));
            }}
          />
        )}
        </>
      )}
    </div>
  );
};

export default TextManagementTab;
