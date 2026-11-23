/**
 * 指派任務 dialog — #4140.
 *
 * Teachers had four different places to hand out a task (首頁 quick action,
 * 作業管理, the class's 建立任務 panel, 自學課文庫's 指派課文) and the form
 * itself was a flat dropdown of ~179 lessons. Every entry point now opens this
 * one dialog:
 *   1. 選課文 — search by title, grouped by grade
 *   2. 派給哪些班 — classes grouped by grade, several at once (teachers often
 *      teach several grades); 全班 / 部分學生 when exactly one class is picked
 *   3. 期限 (+ optional title, note, reading goals under 更多設定)
 * Opened from a class, that class is ticked; opened from 課文庫, the lesson is.
 */
import React, { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../../../contexts/AuthContext';
import ReadingGoalsForm, { GoalsFormState } from '../../../components/teacher/ReadingGoalsForm';
import { ZhTWDatePicker } from '../../../components/ui/ZhTWDatePicker';
import { fetchStories } from '../../../services/api';
import { createAssignment, AssignmentApiError } from '../../../services/assignmentApi';
import {
  ClassroomResponse,
  StudentInClassroomResponse,
  getClassroomDetail,
  listMyClassrooms,
} from '../../../services/classroomApi';
import type { Story } from '../../../types';
import { compareClassNames, groupClassroomsByGrade } from '../groupClassroomsByGrade';
import { groupStoriesByGrade } from './storyGroups';

export interface AssignTaskResult {
  storyId: string;
  classroomIds: number[];
}

interface AssignTaskDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called once every selected class got the task. */
  onCreated?: (result: AssignTaskResult) => void;
  /** Ticked when the dialog opens (e.g. the class the teacher is looking at). */
  initialClassroomIds?: number[];
  /** Pre-selected lesson (e.g. opened from 課文庫). */
  initialStoryId?: string;
}

const EMPTY_GOALS: GoalsFormState = { target_cpm: null, target_accuracy: null, difficulty_label: null };

const toggle = (ids: number[], id: number) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

const AssignTaskDialog: React.FC<AssignTaskDialogProps> = ({
  open,
  onClose,
  onCreated,
  initialClassroomIds,
  initialStoryId,
}) => {
  const { token } = useAuth();
  const searchRef = useRef<HTMLInputElement>(null);

  const [stories, setStories] = useState<Story[]>([]);
  const [storiesError, setStoriesError] = useState('');
  const [isLoadingStories, setIsLoadingStories] = useState(false);
  const [classrooms, setClassrooms] = useState<ClassroomResponse[]>([]);
  const [classroomsError, setClassroomsError] = useState('');

  const [query, setQuery] = useState('');
  const [storyId, setStoryId] = useState('');
  const [classroomIds, setClassroomIds] = useState<number[]>([]);
  const [someStudents, setSomeStudents] = useState(false);
  const [students, setStudents] = useState<StudentInClassroomResponse[]>([]);
  const [studentIds, setStudentIds] = useState<number[]>([]);
  const [dueDate, setDueDate] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [skipCompleted, setSkipCompleted] = useState(false);
  const [goals, setGoals] = useState<GoalsFormState>(EMPTY_GOALS);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Fresh form every time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setStoryId(initialStoryId ?? '');
    setClassroomIds(initialClassroomIds ?? []);
    setSomeStudents(false);
    setStudentIds([]);
    setDueDate('');
    setTitle('');
    setDescription('');
    setSkipCompleted(false);
    setGoals(EMPTY_GOALS);
    setError('');
    // initial* are read once per open on purpose — re-reading them while the
    // dialog is open would wipe what the teacher already picked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const loadStories = () => {
    setIsLoadingStories(true);
    setStoriesError('');
    fetchStories()
      .then((data) => setStories(data.stories))
      .catch((err) => setStoriesError(err instanceof Error ? err.message : '無法載入課文列表'))
      .finally(() => setIsLoadingStories(false));
  };

  useEffect(() => {
    if (!open || stories.length > 0) return;
    loadStories();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || !token) return;
    setClassroomsError('');
    listMyClassrooms(token, { limit: 100 })
      .then((r) => setClassrooms(r.items.filter((c) => c.is_active !== false)))
      .catch(() => setClassroomsError('無法載入班級列表'));
  }, [open, token]);

  // 部分學生 only makes sense for a single class.
  const singleClassId = classroomIds.length === 1 ? classroomIds[0] : null;
  useEffect(() => {
    setSomeStudents(false);
    setStudentIds([]);
    if (!token || singleClassId === null) {
      setStudents([]);
      return;
    }
    getClassroomDetail(token, singleClassId)
      .then((d) => setStudents(d.students))
      .catch(() => setStudents([]));
  }, [token, singleClassId]);

  useEffect(() => {
    if (open && !initialStoryId) searchRef.current?.focus();
  }, [open, initialStoryId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, isSubmitting, onClose]);

  const storyGroups = useMemo(() => groupStoriesByGrade(stories, query), [stories, query]);
  const selectedStory = stories.find((s) => s.id === storyId) ?? null;
  const classGroups = useMemo(
    () => groupClassroomsByGrade([...classrooms].sort((a, b) => compareClassNames(a.name, b.name))),
    [classrooms],
  );
  const storyGrade = selectedStory ? (selectedStory.grade ?? selectedStory.level ?? null) : null;

  if (!open) return null;

  const canSubmit =
    !isSubmitting && storyId !== '' && classroomIds.length > 0 && !(someStudents && studentIds.length === 0);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !canSubmit) return;
    setIsSubmitting(true);
    setError('');
    const base = {
      story_id: storyId,
      title: title.trim() || undefined,
      description: description.trim() || undefined,
      due_date: dueDate || undefined,
      target_cpm: goals.target_cpm,
      target_accuracy: goals.target_accuracy,
      difficulty_label: goals.difficulty_label,
      skip_completed_steps: skipCompleted,
    };
    const failed: number[] = [];
    const done: number[] = [];
    for (const id of classroomIds) {
      try {
        await createAssignment(token, id, {
          ...base,
          ...(someStudents && singleClassId === id ? { student_ids: studentIds } : {}),
        });
        done.push(id);
      } catch (err) {
        failed.push(id);
        if (classroomIds.length === 1) {
          setError(err instanceof AssignmentApiError ? err.message : '指派失敗，請再試一次');
        }
      }
    }
    setIsSubmitting(false);
    if (failed.length === 0) {
      onCreated?.({ storyId, classroomIds: done });
      onClose();
      return;
    }
    if (classroomIds.length > 1) {
      const name = (id: number) => classrooms.find((c) => c.id === id)?.name ?? `#${id}`;
      setError(
        done.length > 0
          ? `已派給 ${done.map(name).join('、')}；${failed.map(name).join('、')} 沒有派成功，請再按一次「指派」`
          : `${failed.map(name).join('、')} 沒有派成功，請再試一次`,
      );
    }
    // Keep only the classes that still need it, so pressing 指派 again does not duplicate.
    setClassroomIds(failed);
    if (done.length > 0) onCreated?.({ storyId, classroomIds: done });
  };

  return createPortal(
    <div
      // Portalled to <body>, outside AppShell's .font-teacher-ui wrapper (#3985) —
      // re-apply it or the dialog falls back to the student kaishu font.
      className="font-teacher-ui fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/40 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="assign-task-title"
        className="bg-white w-full sm:max-w-2xl sm:rounded-2xl shadow-xl flex flex-col max-h-full sm:max-h-[90vh]"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h2 id="assign-task-title" className="text-lg font-bold text-gray-900">指派任務</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="關閉"
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-6">
            {/* 1. 課文 */}
            <fieldset>
              <legend className="text-sm font-semibold text-gray-800 mb-2">1. 選課文</legend>
              {selectedStory && (
                <p className="mb-2 text-sm text-gray-700">
                  已選：<span className="font-semibold text-gray-900">{selectedStory.title}</span>
                </p>
              )}
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="輸入課名搜尋"
                aria-label="搜尋課文"
                className="w-full h-10 px-3 rounded-lg border border-gray-300 text-sm text-gray-900 bg-white placeholder-gray-400 focus:outline-hidden focus:ring-2 focus:ring-[#19A696]/40 focus:border-[#19A696]"
              />
              <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-gray-200" role="radiogroup" aria-label="課文">
                {isLoadingStories && <p className="px-3 py-3 text-sm text-gray-500">載入課文中…</p>}
                {storiesError && (
                  <p className="px-3 py-3 text-sm text-red-700">
                    載入課文失敗：{storiesError}
                    <button type="button" onClick={loadStories} className="ml-2 underline cursor-pointer">重試</button>
                  </p>
                )}
                {!isLoadingStories && !storiesError && storyGroups.length === 0 && (
                  <p className="px-3 py-3 text-sm text-gray-500">
                    找不到「{query}」
                    <button type="button" onClick={() => setQuery('')} className="ml-2 underline cursor-pointer">清除搜尋</button>
                  </p>
                )}
                {storyGroups.map((group) => (
                  <div key={group.key}>
                    <p className="sticky top-0 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-500 border-b border-gray-100">
                      {group.label}
                    </p>
                    {group.stories.map((story) => (
                      <label
                        key={story.id}
                        className={`flex items-center gap-2 px-3 py-2 text-sm cursor-pointer border-b border-gray-50 ${
                          story.id === storyId ? 'bg-[#2A73C2]/10 text-gray-900 font-medium' : 'text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        <input
                          type="radio"
                          name="assign-task-story"
                          value={story.id}
                          checked={story.id === storyId}
                          onChange={() => setStoryId(story.id)}
                        />
                        {story.title}
                      </label>
                    ))}
                  </div>
                ))}
              </div>
            </fieldset>

            {/* 2. 班級 */}
            <fieldset>
              <legend className="text-sm font-semibold text-gray-800 mb-2">2. 派給哪些班</legend>
              {classroomsError && <p className="text-sm text-red-700">{classroomsError}</p>}
              {!classroomsError && classrooms.length === 0 && (
                <p className="text-sm text-gray-500">還沒有班級，請先在首頁建立班級</p>
              )}
              <div className="space-y-2">
                {classGroups.map((group) => (
                  <div key={group.key} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <span className="w-20 shrink-0 text-xs font-semibold text-gray-500">{group.label}</span>
                    {group.classrooms.map((c) => (
                      <label key={c.id} className="inline-flex items-center gap-2 text-sm text-gray-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={classroomIds.includes(c.id)}
                          onChange={() => setClassroomIds((ids) => toggle(ids, c.id))}
                        />
                        {c.name}
                      </label>
                    ))}
                  </div>
                ))}
              </div>

              {singleClassId !== null && (
                <div className="mt-3 rounded-lg bg-gray-50 p-3 space-y-2">
                  <div className="flex flex-wrap gap-4 text-sm">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input type="radio" name="assign-task-target" checked={!someStudents} onChange={() => setSomeStudents(false)} />
                      全班（{students.length} 人）
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input type="radio" name="assign-task-target" checked={someStudents} onChange={() => setSomeStudents(true)} />
                      部分學生
                    </label>
                  </div>
                  {someStudents && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-48 overflow-y-auto" aria-label="選擇學生">
                      {students.map((s) => (
                        <label key={s.id} className="inline-flex items-center gap-2 text-sm cursor-pointer">
                          <input
                            type="checkbox"
                            checked={studentIds.includes(s.id)}
                            onChange={() => setStudentIds((ids) => toggle(ids, s.id))}
                          />
                          {s.name}
                        </label>
                      ))}
                      {studentIds.length === 0 && <p className="col-span-full text-sm text-amber-700">至少勾選一位學生</p>}
                    </div>
                  )}
                </div>
              )}
            </fieldset>

            {/* 3. 期限 */}
            <fieldset>
              <legend className="text-sm font-semibold text-gray-800 mb-2">3. 截止日期（選填）</legend>
              <ZhTWDatePicker id="assign-task-due" value={dueDate} onChange={setDueDate} />
            </fieldset>

            <details className="rounded-lg border border-gray-200">
              <summary className="px-3 py-2 text-sm text-gray-700 cursor-pointer select-none">更多設定（標題、說明、朗讀目標）</summary>
              <div className="px-3 pb-3 pt-1 space-y-3">
                <div>
                  <label htmlFor="assign-task-title-input" className="block text-sm text-gray-700 mb-1">任務標題（留空用課名）</label>
                  <input
                    id="assign-task-title-input"
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-gray-300 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="assign-task-desc" className="block text-sm text-gray-700 mb-1">說明</label>
                  <textarea
                    id="assign-task-desc"
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 text-sm resize-none"
                  />
                </div>
                <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={skipCompleted} onChange={(e) => setSkipCompleted(e.target.checked)} />
                  跳過已完成步驟（學生重做時略過上次完成的環節）
                </label>
                <ReadingGoalsForm
                  value={goals}
                  onChange={setGoals}
                  grade={storyGrade && /^\d+$/.test(storyGrade) ? Number(storyGrade) : null}
                />
              </div>
            </details>
          </div>

          <div className="border-t border-gray-100 px-5 py-3 space-y-2">
            {error && (
              <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>
            )}
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm text-gray-500">
                {classroomIds.length > 0 ? `派給 ${classroomIds.length} 個班` : '還沒選班級'}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmitting}
                  className="h-10 px-4 rounded-lg border border-gray-300 text-sm text-gray-700 hover:bg-gray-50 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="h-10 px-5 rounded-lg bg-[#2A73C2] hover:bg-[#2668B0] disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold cursor-pointer"
                >
                  {isSubmitting ? '指派中…' : '指派'}
                </button>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
};

export default AssignTaskDialog;
