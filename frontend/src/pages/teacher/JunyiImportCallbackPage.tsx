/**
 * JunyiImportCallbackPage — Junyi sends the teacher back here after they
 * approve or refuse the class import (issue #4109).
 *
 * The page finishes the authorization through the backend, then shows the same
 * class picker as the 建立班級 dialog.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { completeJunyiAuthorization, JunyiAuthorizationResult } from '../../services/classroomApi';
import JunyiClassImportSection from './JunyiClassImportSection';
import { goToJunyiAuthorization, takeJunyiImportPending } from './junyiImportAuthorization';

const JunyiImportCallbackPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { token } = useAuth();
  const [schoolId, setSchoolId] = useState<number | null>(null);
  const [authorized, setAuthorized] = useState<JunyiAuthorizationResult | null>(null);
  const [error, setError] = useState('');
  const started = useRef(false); // the code works once; StrictMode runs effects twice

  useEffect(() => {
    if (started.current || !token) return;
    started.current = true;

    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const iss = searchParams.get('iss');
    const oauthError = searchParams.get('error');
    // Keep the one-time code out of browser history.
    window.history.replaceState({}, '', '/junyi-import-callback');

    const pending = takeJunyiImportPending();
    if (pending) setSchoolId(pending.schoolId);
    if (oauthError === 'access_denied') {
      setError('你在均一選擇了不允許，所以沒有匯入任何班級');
      return;
    }
    if (!pending) {
      setError('找不到這次的授權紀錄，可能是重新整理了頁面或換了分頁。請回班級列表重新匯入');
      return;
    }
    if (!code || !state || !iss) {
      setError('均一沒有完成授權，請重新授權');
      return;
    }
    completeJunyiAuthorization(token, pending.schoolId, { pending: pending.pending, code, state, iss })
      .then(setAuthorized)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : '均一授權失敗，請重新授權');
      });
  }, [searchParams, token]);

  const handleRetry = async () => {
    if (!token || schoolId == null) return;
    try {
      await goToJunyiAuthorization(token, schoolId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法前往均一授權，請稍後再試');
    }
  };

  return (
    <div className="max-w-xl mx-auto px-4 py-8 space-y-4">
      <h1 className="text-2xl font-bold text-gray-900">匯入均一班級學生</h1>
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-3 py-2">
          {error}
        </div>
      )}
      {error && schoolId != null && (
        <button
          type="button"
          onClick={handleRetry}
          className="bg-[#11806F] hover:bg-[#0E7366] text-white px-5 py-2 rounded-lg font-medium text-sm transition-colors"
        >
          重新前往均一授權
        </button>
      )}
      {!error && !authorized && <p className="text-sm text-gray-500">正在讀取你的均一班級...</p>}
      {authorized && token && schoolId != null && (
        <JunyiClassImportSection token={token} schoolId={schoolId} authorized={authorized} onImported={() => {}} />
      )}
      <Link to="/teacher-home" className="inline-block text-sm text-[#11806F] underline">
        回班級列表
      </Link>
    </div>
  );
};

export default JunyiImportCallbackPage;
