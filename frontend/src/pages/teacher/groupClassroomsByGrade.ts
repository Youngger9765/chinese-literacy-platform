import type { ClassroomResponse } from '../../services/classroomApi';

/**
 * #4140: group the class cards by grade — a teacher with several grades
 * finds a class by its grade first. Active classes come grouped by grade
 * (ascending, 未設定年級 last); 已停用 classes are collected at the end so
 * they never sit between the classes in use.
 */
export interface ClassroomGroup {
  key: string;
  label: string;
  classrooms: ClassroomResponse[];
}

export function groupClassroomsByGrade(classrooms: ClassroomResponse[]): ClassroomGroup[] {
  const active = classrooms.filter((cr) => cr.is_active !== false);
  const inactive = classrooms.filter((cr) => cr.is_active === false);
  const byGrade = new Map<number | null, ClassroomResponse[]>();
  for (const cr of active) {
    const grade = cr.grade ?? null;
    byGrade.set(grade, [...(byGrade.get(grade) ?? []), cr]);
  }
  const grades = [...byGrade.keys()].sort((a, b) => (a ?? 99) - (b ?? 99));
  const groups: ClassroomGroup[] = grades.map((grade) => ({
    key: grade == null ? 'grade-none' : `grade-${grade}`,
    label: grade == null ? '未設定年級' : `${grade} 年級`,
    classrooms: byGrade.get(grade) ?? [],
  }));
  if (inactive.length > 0) {
    groups.push({ key: 'inactive', label: '已停用', classrooms: inactive });
  }
  return groups;
}

/**
 * #4140: order class names the way teachers say them. Plain zh-TW
 * localeCompare sorts by stroke count, so 四年乙班 (乙: 1 stroke) came before
 * 四年甲班 (甲: 5). Heavenly stems (甲乙丙丁…) are compared by their order,
 * and digits numerically (3班 before 10班).
 */
const STEMS = '甲乙丙丁戊己庚辛壬癸';

function stemKey(name: string): string {
  return name.replace(/[甲乙丙丁戊己庚辛壬癸]/g, (ch) => String(STEMS.indexOf(ch)).padStart(2, '0'));
}

export function compareClassNames(a: string, b: string): number {
  return stemKey(a).localeCompare(stemKey(b), 'zh-TW', { numeric: true });
}
