/**
 * TeacherSidebar — nav items for teacher workspace view.
 *
 * Extracted from Sidebar.tsx (Issue #1937).
 */

import React from 'react';
import { NavButton, type NavItem } from './NavButton';
import { isActive } from './sidebarUtils';
import { useLocation } from 'react-router-dom';

export interface TeacherSidebarProps {
  collapsed: boolean;
  onNavigate: (path: string) => void;
}

export const TeacherSidebar: React.FC<TeacherSidebarProps> = ({
  collapsed,
  onNavigate,
}) => {
  const { pathname } = useLocation();

  const items: NavItem[] = getTeacherNavItems();

  return (
    <nav aria-label="教師導覽" className="flex flex-col gap-1.5">
      {items.map((item) => (
        <NavButton
          key={item.path}
          item={item}
          collapsed={collapsed}
          active={isActive(pathname, item.path)}
          onClick={() => onNavigate(item.path)}
          variant="teacher"
        />
      ))}
    </nav>
  );
};

/**
 * Flat list of teacher nav items — the single source (used by the sidebar
 * above AND by MobileTabBar).
 *
 * These used to be written out twice, once here and once inline in the
 * component. Adding an entry to one copy and not the other is invisible:
 * the sidebar gains it, the mobile tab bar silently does not (#3142).
 */
/**
 * issue #3633: 跨班賽季 (/teacher/league) and 課堂搶答 (/teacher/live) used
 * to be two separate entries here. They collapse into a single 「遊戲區」
 * entry that gathers the per-class switches (reusing
 * <ClassroomPkSettingsPanel>) and links out to these same two pages — see
 * TeacherGameHubPage.tsx. The old routes are untouched.
 */
/**
 * #4140: teachers could not read the old menu (four nav layers side by side).
 * The first level is now the teacher's daily jobs, not the system's sections:
 * 首頁 (classes + what needs reviewing), 所有任務 (every class's tasks),
 * 課文庫 (browse / try / assign lessons), 上課工具 (live tools used during a
 * lesson). 班級管理 merged into 首頁 — the class cards live there. 使用說明 moved to the sidebar footer / the
 * mobile 「更多」 drawer (Sidebar.tsx) so it no longer competes with the
 * daily jobs. Flow spec: private/teacher-ux/teacher-flow.md §2.
 */
export function getTeacherNavItems(): NavItem[] {
  return [
    { icon: '🏠', label: '首頁', path: '/teacher-home' },
    { icon: '📋', label: '所有任務', path: '/teacher/assignments' },
    { icon: '📚', label: '課文庫', path: '/teacher/library' },
    {
      icon: '🧰',
      label: '上課工具',
      path: '/teacher/game-hub',
      description: '課堂即時、課堂搶答、班級內 PK、跨班賽季',
    },
  ];
}

/**
 * Secondary teacher links shown in the sidebar footer (desktop) and the
 * 「更多」 drawer (mobile). /help had no entry anywhere in the UI until
 * #3142 — keep it reachable even though it is no longer a primary item.
 */
export const TEACHER_HELP_ITEM: NavItem = { icon: '❓', label: '使用說明', path: '/help' };
