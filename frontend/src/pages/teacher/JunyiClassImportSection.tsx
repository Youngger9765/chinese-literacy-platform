/**
 * JunyiClassImportSection — issue #3380.
 *
 * Lives inside the teacher's "建立班級" dialog as the "匯入均一班級學生" option.
 * Lets a teacher import their Junyi classes + students on demand (no nightly
 * sync, no new DB table — see issue #3380 for the full architecture).
 *
 * Three render states:
 * 1. Feature flag off (API 404)      -> renders null (nothing at all).
 * 2. Teacher not linked to Junyi SSO -> explanatory text, no checkboxes.
 * 3. Teacher linked, classes returned -> checkboxes; already-imported ones are
 *    disabled + labelled "已匯入"; select + import shows the result stats;
 *    a T+1 freshness note is always shown.
 *
 * #4109: when the backend reads Junyi's classroom API instead of BigQuery, the
 * list answers `authorization_required` and this shows a button that sends the
 * teacher to Junyi. JunyiImportCallbackPage then renders this section again
 * with `authorized`. That authorization is good for one import within 10
 * minutes, so afterwards the button comes back.
 */
import React, { useEffect, useState } from 'react';
import {
  listJunyiImportableClasses,
  importJunyiClasses,
  ClassroomApiError,
  JunyiAuthorizationResult,
  JunyiImportableClass,
  JunyiImportResult,
} from '../../services/classroomApi';
import { goToJunyiAuthorization } from './junyiImportAuthorization';

interface JunyiClassImportSectionProps {
  token: string;
  schoolId: number;
  onImported: () => void;
  /** Set once the teacher has approved on Junyi (#4109). */
  authorized?: JunyiAuthorizationResult;
}

const JunyiClassImportSection: React.FC<JunyiClassImportSectionProps> = ({
  token,
  schoolId,
  onImported,
  authorized,
}) => {
  const [loading, setLoading] = useState(!authorized);
  const [hidden, setHidden] = useState(false); // feature flag off (404)
  const [linked, setLinked] = useState(!!authorized);
  const [needsAuthorization, setNeedsAuthorization] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [classes, setClasses] = useState<JunyiImportableClass[]>(authorized?.classes ?? []);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<JunyiImportResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (authorized) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await listJunyiImportableClasses(token, schoolId);
        if (cancelled) return;
        setLinked(res.linked);
        setNeedsAuthorization(res.authorization_required ?? false);
        setClasses(res.classes);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ClassroomApiError && err.status === 404) {
          // Feature flag off — hide the whole section with no error flash.
          setHidden(true);
        } else {
          setError(err instanceof Error ? err.message : '無法載入均一班級');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, schoolId, authorized]);

  const toggle = (classId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(classId)) next.delete(classId);
      else next.add(classId);
      return next;
    });
  };

  const handleImport = async () => {
    const ids = Array.from(selected);
    if (ids.length === 0 || importing) return;
    setImporting(true);
    setError('');
    try {
      const res = authorized
        ? await importJunyiClasses(token, schoolId, ids, authorized.import_session!)
        : await importJunyiClasses(token, schoolId, ids);
      setResult(res);
      if (authorized) setNeedsAuthorization(true); // revoked after the import
      onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : '匯入失敗');
      // Junyi being down (503) keeps the authorization; retrying is enough.
      // After any other answer the backend has already given it up.
      if (authorized && err instanceof ClassroomApiError && [400, 409].includes(err.status)) {
        setNeedsAuthorization(true);
      }
    } finally {
      setImporting(false);
    }
  };

  const handleAuthorize = async () => {
    setRedirecting(true);
    setError('');
    try {
      await goToJunyiAuthorization(token, schoolId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法前往均一授權，請稍後再試');
      setRedirecting(false);
    }
  };

  if (hidden) return null;

  if (loading) {
    return <p className="text-sm text-gray-500">載入中...</p>;
  }

  if (!linked) {
    return (
      <p className="text-sm text-gray-600">
        請先使用均一帳號登入過 LingoLeap，才能匯入均一班級學生
      </p>
    );
  }

  const errorBox = error && (
    <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-3 py-2">
      {error}
    </div>
  );
  const resultBox = result && (
    <div className="bg-green-50 border border-green-200 text-green-800 text-sm rounded-lg px-3 py-2">
      新增 {result.added_students} 位、已存在略過 {result.skipped_existing_students} 位
    </div>
  );

  if (needsAuthorization) {
    return (
      <div className="space-y-3">
        {errorBox}
        {resultBox}
        <p className="text-sm text-gray-600">
          {result
            ? '匯入完成，這次的均一授權已經結束。要匯入其他班級，請再授權一次'
            : '按下按鈕後會前往均一，請用你的均一帳號按「允許」，再回來選擇班級。授權只能讀取你建立的班級，10 分鐘內有效'}
        </p>
        <button
          type="button"
          onClick={handleAuthorize}
          disabled={redirecting}
          className="bg-[#11806F] hover:bg-[#0E7366] disabled:opacity-50 disabled:cursor-not-allowed text-white px-5 py-2 rounded-lg font-medium text-sm transition-colors"
        >
          {redirecting ? '前往均一中...' : '前往均一授權'}
        </button>
      </div>
    );
  }

  if (authorized && authorized.import_session === null) {
    return (
      <p className="text-sm text-gray-600">
        {classes.length === 0
          ? '你在均一還沒有建立班級，所以沒有可以匯入的班級'
          : '你在均一建立的班級都已經匯入了'}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {authorized ? (
        <p className="text-sm text-gray-600">請在 10 分鐘內選好班級並匯入，超過時間要重新授權</p>
      ) : (
        /* #3498: the import reads Junyi's daily backup, so it runs a day behind
           Junyi -- for new students too, not only new classes. */
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          資料來自均一的每日備份，通常比均一晚一天：今天才在均一建的班、或今天才加入班上的學生，明天才匯得進來
        </p>
      )}

      {errorBox}

      <ul className="space-y-2">
        {classes.map((cls) => (
          <li
            key={cls.junyi_class_id}
            className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm"
          >
            <label className="flex items-center gap-2 flex-1 cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 rounded-sm border-gray-300 text-[#19A696] focus:ring-[#19A696]"
                disabled={cls.already_imported}
                checked={selected.has(cls.junyi_class_id)}
                onChange={() => toggle(cls.junyi_class_id)}
              />
              <span className="text-gray-900">{cls.class_name}</span>
              <span className="text-xs text-gray-400">（{cls.student_count} 位）</span>
            </label>
            {cls.already_imported && (
              <span className="text-xs text-gray-500 shrink-0">已匯入</span>
            )}
          </li>
        ))}
      </ul>

      {resultBox}

      <button
        type="button"
        onClick={handleImport}
        disabled={selected.size === 0 || importing}
        className="bg-[#11806F] hover:bg-[#0E7366] disabled:opacity-50 disabled:cursor-not-allowed text-white px-5 py-2 rounded-lg font-medium text-sm transition-colors"
      >
        {importing ? '匯入中...' : '匯入'}
      </button>
    </div>
  );
};

export default JunyiClassImportSection;
