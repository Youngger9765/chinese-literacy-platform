/**
 * 班級切換器 (#3367)
 *
 * 現場回饋：多班級時容易混淆。頁首常駐一個切換器，切到別班時停在同一個分頁，
 * 老師不必回班級列表再點進來、也不會弄丟正在看的分頁。
 *
 * #4140: this is now the class page's title — the class name itself is the
 * dropdown (班名 ▾), on every screen width. It replaced the persistent
 * 「我的班級」 column, which was one of the four nav layers teachers could
 * not read. Options are grouped by grade (teachers often teach several
 * grades); 已停用 classes come last. With a single class it is plain text.
 */
import React, { useEffect, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { ClassroomResponse, listMyClassrooms } from '../../../services/classroomApi';
import { compareClassNames, groupClassroomsByGrade } from '../groupClassroomsByGrade';

interface ClassSwitcherProps {
  currentId: number;
  /** Shown as plain text until the list loads, and when there is nothing to switch to. */
  currentName: string;
  onSwitch: (classroomId: number) => void;
}

const titleClass = 'text-xl sm:text-2xl font-bold text-gray-900';

const ClassSwitcher: React.FC<ClassSwitcherProps> = ({ currentId, currentName, onSwitch }) => {
  const { token } = useAuth();
  const [classrooms, setClassrooms] = useState<ClassroomResponse[]>([]);

  useEffect(() => {
    if (!token) return;
    listMyClassrooms(token, { limit: 100 })
      .then((r) => setClassrooms(r.items))
      .catch(() => setClassrooms([]));
  }, [token]);

  // A single class has nothing to switch to; don't add a control that does nothing.
  if (classrooms.length < 2) {
    return <h1 className={titleClass}>{currentName}</h1>;
  }

  const groups = groupClassroomsByGrade(
    [...classrooms].sort((a, b) => compareClassNames(a.name, b.name)),
  );

  return (
    <h1 className="min-w-0">
      <label className="sr-only" htmlFor="class-switcher">切換班級</label>
      <select
        id="class-switcher"
        value={currentId}
        onChange={(e) => onSwitch(Number(e.target.value))}
        className={`${titleClass} max-w-full truncate rounded-lg border border-transparent bg-transparent py-1 pl-2 pr-8 -ml-2 cursor-pointer hover:border-gray-300 hover:bg-white focus:border-gray-300 focus:bg-white`}
        aria-label="切換班級"
      >
        {groups.map((group) => (
          <optgroup key={group.key} label={group.label}>
            {group.classrooms.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </h1>
  );
};

export default ClassSwitcher;
