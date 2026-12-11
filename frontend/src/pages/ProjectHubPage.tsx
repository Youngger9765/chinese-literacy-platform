import React from 'react';
import { useNavigate } from 'react-router-dom';

interface LinkItem {
  title: string;
  description: string;
  href: string;
  external?: boolean;
  badge?: string;
}

interface SectionCardProps {
  eyebrow: string;
  title: string;
  description: string;
  children: React.ReactNode;
}

const REPO_BLOB_BASE =
  'https://github.com/Youngger9765/chinese-literacy-platform/blob/staging';

const importantLinks: LinkItem[] = [
  {
    title: 'PRD',
    description: '產品需求文件，包含功能範圍、User Stories 與驗收標準。',
    href: `${REPO_BLOB_BASE}/docs/PRD.md`,
    badge: 'Core',
  },
  {
    title: '里程碑',
    description: '6 個月 roadmap 與階段性目標。',
    href: 'https://youngger9765.github.io/chinese-literacy-platform/roadmap-6month.html',
    external: true,
    badge: 'Roadmap',
  },
];

const weeklyHighlights: string[] = [
  'ROADMAP v3.3 與模組架構重整已更新完成。',
  '本週重點從大量開發切回「收斂、review、測試、決策」四件事。',
];

const agendaItems: string[] = [
  '5 分鐘：確認上次 action items 是否完成。',
  '5 分鐘：收斂本週技術風險與下週 demo / 測試安排。',
];

const SectionCard: React.FC<SectionCardProps> = ({
  eyebrow,
  title,
  description,
  children,
}) => (
  <section className="rounded-3xl border border-slate-200 bg-white/90 p-6 shadow-xs shadow-slate-200/70 backdrop-blur-sm">
    <p className="text-xs font-semibold uppercase tracking-[0.24em] text-emerald-700">{eyebrow}</p>
    <div className="mt-3">
      <h2 className="text-2xl font-bold text-slate-900">{title}</h2>
      <p className="mt-2 text-sm leading-6 text-slate-600">{description}</p>
    </div>
    <div className="mt-5">{children}</div>
  </section>
);

const ResourceLinkCard: React.FC<LinkItem> = ({ title, description, href, external, badge }) => (
  <a
    href={href}
    target={external ? '_blank' : '_self'}
    rel={external ? 'noreferrer' : undefined}
    className="group rounded-2xl border border-slate-200 bg-slate-50/80 p-4 transition hover:-translate-y-0.5 hover:border-emerald-300 hover:bg-white hover:shadow-md"
  >
    <div className="flex items-start justify-between gap-3">
      <div>
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        <p className="mt-1 text-sm leading-6 text-slate-600">{description}</p>
      </div>
      {badge ? (
        <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
          {badge}
        </span>
      ) : null}
    </div>
    <div className="mt-3 text-sm font-medium text-emerald-700 group-hover:text-emerald-800">
      前往連結
    </div>
  </a>
);

const ProjectHubPage: React.FC = () => {
  const navigate = useNavigate();

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top_left,rgba(16,185,129,0.18),transparent_35%),linear-gradient(180deg,#f8fafc_0%,#eefbf5_52%,#f8fafc_100%)]">
      <header className="border-b border-slate-200/80 bg-white/80 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.28em] text-emerald-700">
              LingoLeap Hub
            </p>
            <h1 className="mt-1 text-xl font-bold text-slate-900 sm:text-2xl">專案文件入口</h1>
          </div>
          <button
            onClick={() => navigate(-1)}
            className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-300 hover:text-slate-900"
          >
            返回
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <section className="rounded-4xl border border-slate-200/80 bg-slate-900 px-6 py-8 text-white shadow-xl shadow-emerald-100 sm:px-8">
          <div className="max-w-3xl">
            <p className="text-sm font-semibold uppercase tracking-[0.32em] text-emerald-300">
              Route
            </p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">`/hub`</h2>
            <p className="mt-4 text-sm leading-7 text-slate-200 sm:text-base sm:leading-6">
              這頁把週報、明天會議議程和核心文件集中在同一個入口。
              也保留 ` /docs ` 可直接打開同一頁，方便沿用原本記法。
            </p>
          </div>
        </section>

        <div className="mt-8 grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
          <SectionCard
            eyebrow="Weekly Report"
            title="本週週報"
            description="本週重點是收斂現有成果，讓 review、文件與決策跟上開發速度。"
          >
            <ul className="space-y-3 text-sm leading-6 text-slate-700">
              {weeklyHighlights.map((item) => (
                <li key={item} className="rounded-2xl bg-slate-50 px-4 py-3">
                  {item}
                </li>
              ))}
            </ul>
          </SectionCard>

          <SectionCard
            eyebrow="Tomorrow"
            title="2026-03-20 會議議程"
            description="明天開會可以直接照這幾段走。"
          >
            <ol className="space-y-3 text-sm leading-6 text-slate-700">
              {agendaItems.map((item, index) => (
                <li key={item} className="flex gap-3 rounded-2xl bg-slate-50 px-4 py-3">
                  <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-emerald-600 text-xs font-semibold text-white">
                    {index + 1}
                  </span>
                  <span>{item}</span>
                </li>
              ))}
            </ol>
          </SectionCard>
        </div>

        <div className="mt-6">
          <SectionCard
            eyebrow="Resources"
            title="重要文件連結"
            description="把最常用的文件集中成一排，開會或同步時不用再找。"
          >
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {importantLinks.map((link) => (
                <ResourceLinkCard key={link.title} {...link} />
              ))}
            </div>
          </SectionCard>
        </div>
      </main>
    </div>
  );
};

export default ProjectHubPage;
