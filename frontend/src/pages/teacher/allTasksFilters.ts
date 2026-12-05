/**
 * 所有任務's filters in the URL (#4140): ?classroom=<id>&status=<filter>.
 *
 * Shared by the 所有任務 page, which reads and writes them, and the class page,
 * which links to its closed tasks and returns from a task opened in 所有任務.
 */
export type TaskStatus = 'open' | 'overdue' | 'closed';
export type StatusFilter = TaskStatus | 'all';

export const STATUS_FILTERS: StatusFilter[] = ['open', 'overdue', 'closed', 'all'];

export function asStatusFilter(value: string | null): StatusFilter | null {
  return STATUS_FILTERS.includes(value as StatusFilter) ? (value as StatusFilter) : null;
}

/**
 * The list's filters, carried through a task as ?back= so its 「← 回所有任務」
 * returns to them. Only the two known keys survive — ?back= is read from the
 * URL, so nothing else in it should reach the address bar.
 */
export function allTasksBackSearch(raw: string | null): string {
  const from = new URLSearchParams(raw ?? '');
  const out = new URLSearchParams();
  const classroom = Number(from.get('classroom'));
  if (Number.isInteger(classroom) && classroom > 0) out.set('classroom', String(classroom));
  const status = asStatusFilter(from.get('status'));
  if (status) out.set('status', status);
  const q = out.toString();
  return q ? `?${q}` : '';
}
