/**
 * TeacherHome — the teacher's 首頁 (route: /teacher-home).
 *
 * #4140: teachers could not read the old menu — 首頁 showed stats and three
 * quick-action cards that all led to /teacher (班級管理), a second page that
 * listed the same classes again. 首頁 now IS the class list: the class cards
 * (grouped by grade, since teachers often teach several grades) and the
 * 建立班級 dialog, both from TeacherDashboard. /teacher redirects here.
 *
 * Later phases add the cross-class 待批閱 queue above the cards and a
 * 「＋指派任務」 button (private/teacher-ux/teacher-flow.md §5 首頁).
 */
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import TeacherDashboard from './TeacherDashboard';

const TeacherHome: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const name = user?.name?.trim();

  return (
    <TeacherDashboard
      heading={name ? `歡迎回來，${name}` : '首頁'}
      onSelectClassroom={(id, justCreated, createdStudents) =>
        navigate(`/teacher/classroom/${id}`, justCreated ? { state: { justCreated, createdStudents } } : undefined)
      }
    />
  );
};

export default TeacherHome;
