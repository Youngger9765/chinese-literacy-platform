/**
 * 上課工具 — `/teacher/game-hub` (#3633 遊戲區, reshaped for #4140).
 *
 * #3633 gathered 跨班賽季／課堂搶答／班級內 PK into one 「遊戲區」 page that
 * listed every class with its three switches. #4140 turns it into the
 * teacher's in-class toolbox, for one class at a time:
 *   - 課堂即時 (LiveMonitorTab): who is working, who is stuck, 看作答 — it used
 *     to be buried in 班級數據 → 今日總覽
 *   - 課堂搶答 / 班級內 PK / 跨班賽季: whether each is on for this class, and
 *     a way into it (/teacher/live and /teacher/league open on this class)
 * The per-class switches themselves now live only in 班級設定
 * (ClassroomPkSettingsPanel) — this page shows their state and links there,
 * instead of being a second place that changes them.
 * ?classroom=<id> picks the class (links from elsewhere keep it).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { listMyClassrooms, ClassroomApiError, type ClassroomResponse } from '../../services/classroomApi';
import { GAME_MODES } from '../../data/gameModes';
import { compareClassNames, groupClassroomsByGrade } from './groupClassroomsByGrade';
import LiveMonitorTab from './LiveMonitorTab';

type ToolFlag = 'live_quiz' | 'pk_human' | 'league';

interface Tool {
  key: ToolFlag;
  emoji: string;
  /** What the button that opens the tool does, if it has a teacher page. */
  action?: { label: string; to: (classroomId: number) => string };
  hint: string;
}

// Titles and descriptions come from the shared game_core registry (#3663),
// so this page and the 班級設定 switches never name a mode differently.
const TOOLS: Tool[] = [
  {
    key: 'live_quiz',
    emoji: '🎮',
    action: { label: '開始搶答', to: (id) => `/teacher/live?classroom=${id}` },
    hint: '投影出題，全班用自己的平板作答',
  },
  {
    key: 'pk_human',
    emoji: '⚔️',
    hint: '開啟後，學生在自己的遊戲區找同學對戰，不用老師主持',
  },
  {
    key: 'league',
    emoji: '🏆',
    action: { label: '查看排行與邀請', to: (id) => `/teacher/league?classroom=${id}` },
    hint: '跟別班比幾週，平常讀課文就累積',
  },
];

function modeMeta(key: ToolFlag) {
  const mode = GAME_MODES.find((m) => m.key === key);
  return { title: mode?.teacherSwitchTitle ?? key };
}

const TeacherGameHubPage: React.FC = () => {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [classrooms, setClassrooms] = useState<ClassroomResponse[] | null>(null);
  const [error, setError] = useState('');

  const load = () => {
    if (!token) return;
    setError('');
    listMyClassrooms(token, { limit: 100 })
      .then((res) =>
        setClassrooms(res.items.filter((c) => c.is_active !== false).sort((a, b) => compareClassNames(a.name, b.name))),
      )
      .catch((err) => {
        setError(err instanceof ClassroomApiError ? err.message : '載入班級失敗，請稍後再試一次');
      });
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const groups = useMemo(() => groupClassroomsByGrade(classrooms ?? []), [classrooms]);
  const requested = Number(searchParams.get('classroom')) || null;
  const selected =
    classrooms?.find((c) => c.id === requested) ?? groups[0]?.classrooms[0] ?? null;

  const selectClassroom = (id: number) => {
    const next = new URLSearchParams(searchParams);
    next.set('classroom', String(id));
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 sm:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">上課工具</h1>
            <p className="text-sm text-gray-500 mt-1">上課時用：看全班現在做到哪、開搶答、看賽季</p>
          </div>
          {classrooms !== null && classrooms.length > 0 && selected && (
            <label className="flex items-center gap-2 text-sm text-gray-600">
              班級
              <select
                value={selected.id}
                onChange={(e) => selectClassroom(Number(e.target.value))}
                aria-label="選擇班級"
                className="h-10 rounded-lg border border-gray-300 px-3 text-base font-semibold text-gray-900 bg-white"
              >
                {groups.map((g) => (
                  <optgroup key={g.key} label={g.label}>
                    {g.classrooms.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          )}
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
            {error} <button type="button" onClick={load} className="underline cursor-pointer">重試</button>
          </p>
        )}
        {classrooms === null && !error && <div className="h-40 rounded-2xl bg-gray-100 animate-pulse" aria-label="載入中" />}
        {classrooms !== null && classrooms.length === 0 && (
          <div className="bg-white rounded-2xl shadow-card p-8 text-center">
            <p className="text-gray-700 font-medium">還沒有班級</p>
            <button
              type="button"
              onClick={() => navigate('/teacher-home', { state: { intent: 'create' } })}
              className="mt-3 h-10 px-4 rounded-lg bg-[#11806F] hover:bg-[#0E7366] text-white text-sm font-medium cursor-pointer"
            >
              建立第一個班
            </button>
          </div>
        )}

        {/* On a phone (in class, walking around) 課堂即時 comes first; on wider
            screens the three tool cards fit in one row above it. */}
        {selected && (
          <div className="flex flex-col gap-6">
            <section aria-label="課堂活動" className="order-2 md:order-1 grid grid-cols-1 md:grid-cols-3 gap-4">
              {TOOLS.map((tool) => {
                const meta = modeMeta(tool.key);
                const on = Boolean(selected[tool.key]);
                return (
                  <div key={tool.key} className="bg-white rounded-2xl shadow-card p-5 flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="text-base font-bold text-gray-900">
                        <span aria-hidden="true" className="mr-1.5">{tool.emoji}</span>
                        {meta.title}
                      </h2>
                      <span
                        className={`shrink-0 text-xs px-2 py-0.5 rounded-md ${
                          on ? 'bg-green-50 text-green-800 border border-green-200' : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {on ? '已開啟' : '未開啟'}
                      </span>
                    </div>
                    <p className="text-sm text-gray-600 flex-1">{tool.hint}</p>
                    <div className="flex flex-wrap items-center gap-3">
                      {tool.action && (
                        <button
                          type="button"
                          onClick={() => navigate(tool.action!.to(selected.id))}
                          aria-label={`${meta.title}：${tool.action.label}`}
                          className="h-10 px-4 rounded-lg bg-[#11806F] hover:bg-[#0E7366] text-white text-sm font-medium cursor-pointer"
                        >
                          {tool.action.label}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => navigate(`/teacher/classroom/${selected.id}?tab=settings`)}
                        className="text-sm text-[#0E6B5E] underline cursor-pointer"
                      >
                        {on ? '在班級設定關閉' : '到班級設定開啟'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>

            {/* LiveMonitorTab brings its own 「課堂即時監控」 heading; the class is the picker above. */}
            <section aria-label={`課堂即時：${selected.name}`} className="order-1 md:order-2 bg-white rounded-2xl shadow-card">
              <LiveMonitorTab key={selected.id} classroomId={selected.id} />
            </section>
          </div>
        )}
      </div>
    </div>
  );
};

export default TeacherGameHubPage;
