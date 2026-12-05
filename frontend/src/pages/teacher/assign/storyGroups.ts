import type { Story } from '../../../types';

/**
 * #4140: the 派任務 lesson picker used to be one flat <select> of ~179
 * lessons. Group them the way a teacher looks for one — by grade (4–9 年級
 * first, then 文言文 / 品格教育, anything else last) — and filter by title.
 */
export interface StoryGroup {
  key: string;
  label: string;
  stories: Story[];
}

function gradeOf(story: Story): string {
  return (story.grade ?? story.level ?? '').trim();
}

/**
 * Teacher-side group heading: 「4 年級」, the same wording as the class
 * groups next to it. Deliberately not utils/gradeLabel (the student
 * library's 「第 4 級」) — on the teacher pages lessons sit beside classes
 * labelled by school year, and two wordings for one number would confuse.
 */
function lessonGroupLabel(grade: string): string {
  if (/^\d+$/.test(grade)) return `${grade} 年級`;
  return grade || '其他';
}

function gradeRank(grade: string): number {
  if (/^\d+$/.test(grade)) return Number(grade);
  if (grade) return 100;
  return 200;
}

export function matchesStorySearch(story: Story, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return story.title.toLowerCase().includes(q);
}

export function groupStoriesByGrade(stories: Story[], query = ''): StoryGroup[] {
  const byGrade = new Map<string, Story[]>();
  for (const story of stories) {
    if (!matchesStorySearch(story, query)) continue;
    const grade = gradeOf(story);
    byGrade.set(grade, [...(byGrade.get(grade) ?? []), story]);
  }
  return [...byGrade.entries()]
    .sort(([a], [b]) => gradeRank(a) - gradeRank(b) || a.localeCompare(b, 'zh-TW'))
    .map(([grade, list]) => ({ key: grade || 'none', label: lessonGroupLabel(grade), stories: list }));
}
