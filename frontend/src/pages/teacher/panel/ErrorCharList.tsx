/**
 * 常錯字 — a row of large characters, each with a short note under it (#4140).
 *
 * Two places show it, with different data behind the same look:
 *   - 學生個人頁: this student's characters misread in two or more lessons
 *     (cross-text-analysis `repeated_error_chars`)
 *   - 任務結果頁: the characters the most students misread in this task
 *     (item-stats `common_error_chars`)
 * Both used to exist on the old 班級數據 sub-pages (跨課文分析, 錯字熱力圖),
 * which #4140 folded into the student and task pages.
 */
import React from 'react';

export interface ErrorCharItem {
  char: string;
  /** e.g. 「3 人」 or 「2 篇・錯 5 次」 */
  note: string;
}

interface ErrorCharListProps {
  title: string;
  /** One line under the title saying what the list counts. */
  hint: string;
  items: ErrorCharItem[];
  /** Shown instead of the list when it is empty. */
  emptyText: string;
}

const ErrorCharList: React.FC<ErrorCharListProps> = ({ title, hint, items, emptyText }) => (
  <section aria-label={title} className="rounded-xl border border-gray-200 p-4">
    <h4 className="font-semibold text-gray-900">{title}</h4>
    <p className="text-sm text-gray-500 mt-0.5">{hint}</p>
    {items.length === 0 ? (
      <p className="mt-2 text-sm text-gray-600">{emptyText}</p>
    ) : (
      <ul className="mt-3 flex flex-wrap gap-2">
        {items.map((it) => (
          <li
            key={it.char}
            className="flex flex-col items-center min-w-16 rounded-lg border border-orange-200 bg-orange-50 px-3 py-2"
          >
            <span className="text-2xl font-bold text-orange-700">{it.char}</span>
            <span className="text-xs text-gray-600 whitespace-nowrap">{it.note}</span>
          </li>
        ))}
      </ul>
    )}
  </section>
);

export default ErrorCharList;
