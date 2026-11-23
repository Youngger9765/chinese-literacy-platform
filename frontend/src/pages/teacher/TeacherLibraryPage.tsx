/**
 * 課文庫 — #4140 (route: /teacher/library).
 *
 * Lessons were only reachable from inside a form (the 派任務 dropdown) or a
 * class's 自學課文庫 panel, and /teacher/my-texts (自建教材) had no entry in
 * the UI at all. One first-level page now holds the teacher's lesson work:
 *   - 平台課文: browse by grade / search, 「我來試做」 (#3074) or 「指派」
 *     (opens the shared 指派任務 dialog with the lesson picked)
 *   - 班級自學書架: what each class's self-study library shows (was 自學課文庫)
 *   - 我的自建教材: MyTextsTab (was the orphan /teacher/my-texts)
 * The view lives in ?view= so links and reloads keep it.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { fetchStories } from '../../services/api';
import { ClassroomResponse, listMyClassrooms } from '../../services/classroomApi';
import type { Story } from '../../types';
import AssignTaskDialog from './assign/AssignTaskDialog';
import { groupStoriesByGrade } from './assign/storyGroups';
import { compareClassNames, groupClassroomsByGrade } from './groupClassroomsByGrade';
import MyTextsTab from './MyTextsTab';
import TextManagementTab from './TextManagementTab';

type LibraryView = 'lessons' | 'shelf' | 'mine';

const VIEWS: { key: LibraryView; label: string }[] = [
  { key: 'lessons', label: '平台課文' },
  { key: 'shelf', label: '班級自學書架' },
  { key: 'mine', label: '我的自建教材' },
];

function LessonsView({ onAssign }: { onAssign: (storyId: string) => void }) {
  const [stories, setStories] = useState<Story[]>([]);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [grade, setGrade] = useState<string>('all');

  const load = () => {
    setIsLoading(true);
    setError('');
    fetchStories()
      .then((d) => setStories(d.stories))
      .catch((e) => setError(e instanceof Error ? e.message : '無法載入課文'))
      .finally(() => setIsLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const allGroups = useMemo(() => groupStoriesByGrade(stories), [stories]);
  const groups = useMemo(
    () => groupStoriesByGrade(stories, query).filter((g) => grade === 'all' || g.key === grade),
    [stories, query, grade],
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600 bg-gray-50 rounded-lg px-3 py-2">
        「我來試做」會以你自己的帳號進入該課，作答不會寫進學生的學習紀錄，也不會出現在班級統計。
      </p>
      <div className="flex flex-col sm:flex-row gap-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="輸入課名搜尋"
          aria-label="搜尋課文"
          className="flex-1 h-10 px-3 rounded-lg border border-gray-300 text-sm bg-white"
        />
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="年級">
        {[{ key: 'all', label: '全部' }, ...allGroups.map((g) => ({ key: g.key, label: g.label }))].map((g) => (
          <button
            key={g.key}
            type="button"
            aria-pressed={grade === g.key}
            onClick={() => setGrade(g.key)}
            className={`h-9 px-3 rounded-full text-sm cursor-pointer ${
              grade === g.key ? 'bg-gray-900 text-white' : 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-50'
            }`}
          >
            {g.label}
          </button>
        ))}
      </div>

      {isLoading && (
        <div className="space-y-2" aria-label="載入中">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-12 rounded-lg bg-gray-100 animate-pulse" />)}
        </div>
      )}
      {error && (
        <p className="text-sm text-red-700">
          {error} <button type="button" onClick={load} className="underline cursor-pointer">重試</button>
        </p>
      )}
      {!isLoading && !error && groups.length === 0 && (
        <p className="text-sm text-gray-500 py-6 text-center">
          找不到「{query}」 <button type="button" onClick={() => setQuery('')} className="underline cursor-pointer">清除搜尋</button>
        </p>
      )}

      {groups.map((group) => (
        <section key={group.key} aria-labelledby={`lib-${group.key}`}>
          <h2 id={`lib-${group.key}`} className="text-sm font-semibold text-gray-500 mb-2">
            {group.label}<span className="ml-1.5 font-normal text-gray-400">{group.stories.length} 課</span>
          </h2>
          <ul className="bg-white rounded-xl shadow-card divide-y divide-gray-100">
            {group.stories.map((story) => (
              <li key={story.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <span className="min-w-0">
                  <span className="block font-medium text-gray-900 wrap-break-word">{story.title}</span>
                  {(story.genre || story.readingStrategy) && (
                    <span className="block text-xs text-gray-500 mt-0.5">
                      {[story.genre, story.readingStrategy].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </span>
                <span className="flex gap-2 shrink-0">
                  <a
                    href={`/learn/${story.id}/lesson-intro`}
                    className="h-9 px-3 inline-flex items-center rounded-lg border border-gray-300 text-sm text-gray-700 hover:bg-gray-50"
                  >
                    我來試做
                  </a>
                  <button
                    type="button"
                    onClick={() => onAssign(story.id)}
                    className="h-9 px-3 rounded-lg bg-[#2A73C2] hover:bg-[#2668B0] text-white text-sm font-medium cursor-pointer"
                  >
                    指派
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ShelfView() {
  const { token } = useAuth();
  const [classrooms, setClassrooms] = useState<ClassroomResponse[] | null>(null);
  const [classroomId, setClassroomId] = useState<number | null>(null);

  useEffect(() => {
    if (!token) return;
    listMyClassrooms(token, { limit: 100 })
      .then((r) => {
        const active = r.items.filter((c) => c.is_active !== false).sort((a, b) => compareClassNames(a.name, b.name));
        setClassrooms(active);
        const first = groupClassroomsByGrade(active)[0]?.classrooms[0];
        if (first) setClassroomId(first.id);
      })
      .catch(() => setClassrooms([]));
  }, [token]);

  if (classrooms === null) return <div className="h-32 rounded-xl bg-gray-100 animate-pulse" aria-label="載入中" />;
  if (classrooms.length === 0) return <p className="text-sm text-gray-500">還沒有班級，請先在首頁建立班級</p>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600">
        書架上的課文會出現在該班學生的自學圖書館，學生可以自己選來練習，不計分、不進任務總表。
      </p>
      <label className="flex items-center gap-2 text-sm text-gray-600">
        班級
        <select
          value={classroomId ?? ''}
          onChange={(e) => setClassroomId(Number(e.target.value))}
          className="h-10 rounded-lg border border-gray-300 px-3 text-gray-900 bg-white"
        >
          {groupClassroomsByGrade(classrooms).map((g) => (
            <optgroup key={g.key} label={g.label}>
              {g.classrooms.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </optgroup>
          ))}
        </select>
      </label>
      {classroomId !== null && (
        <div className="bg-white rounded-2xl shadow-card">
          <TextManagementTab key={classroomId} classroomId={classroomId} />
        </div>
      )}
    </div>
  );
}

const TeacherLibraryPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get('view');
  const view: LibraryView = raw === 'shelf' || raw === 'mine' ? raw : 'lessons';
  const [assignStoryId, setAssignStoryId] = useState<string | null>(null);

  const setView = (next: LibraryView) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'lessons') params.delete('view');
    else params.set('view', next);
    setSearchParams(params, { replace: true });
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 sm:p-8">
      <div className="max-w-5xl mx-auto space-y-5">
        <h1 className="text-2xl font-bold text-gray-900">課文庫</h1>
        <div className="flex flex-wrap gap-1 border-b border-gray-200" role="tablist" aria-label="課文庫分類">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              role="tab"
              aria-selected={view === v.key}
              onClick={() => setView(v.key)}
              className={`px-4 py-2 -mb-px border-b-2 text-sm sm:text-base font-medium cursor-pointer ${
                view === v.key ? 'border-[#11806F] text-[#0E6B5E]' : 'border-transparent text-gray-500 hover:text-gray-800'
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>

        {view === 'lessons' && <LessonsView onAssign={setAssignStoryId} />}
        {view === 'shelf' && <ShelfView />}
        {view === 'mine' && <MyTextsTab />}
      </div>

      <AssignTaskDialog
        open={assignStoryId !== null}
        onClose={() => setAssignStoryId(null)}
        initialStoryId={assignStoryId ?? undefined}
      />
    </div>
  );
};

export default TeacherLibraryPage;
