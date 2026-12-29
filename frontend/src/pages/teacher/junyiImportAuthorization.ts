/**
 * Sends the teacher to Junyi to approve reading their classes, and keeps what
 * the callback page needs to finish (issue #4109).
 *
 * `pending` is sealed by the backend: this tab only stores it and hands it
 * back. sessionStorage is per origin, so the teacher must start on the same
 * site the callback returns to.
 */
import { startJunyiAuthorization } from '../../services/classroomApi';
import { readJSON, safeStorage, writeJSON } from '../../utils/storage';

const PENDING_KEY = 'junyi_import_pending';

export interface JunyiImportPending {
  pending: string;
  schoolId: number;
}

/** Wrapped so tests can observe the navigation without leaving jsdom. */
export const junyiAuthorizationNavigation = {
  assign: (url: string) => window.location.assign(url),
};

export async function goToJunyiAuthorization(token: string, schoolId: number): Promise<void> {
  const { authorization_url, pending } = await startJunyiAuthorization(token, schoolId);
  const value: JunyiImportPending = { pending, schoolId };
  if (!writeJSON('session', PENDING_KEY, value)) {
    throw new Error('瀏覽器封鎖了本機儲存空間，無法前往均一授權。請關閉無痕模式或改用其他瀏覽器');
  }
  junyiAuthorizationNavigation.assign(authorization_url);
}

/** Read the pending authorization once; a reload cannot replay it. */
export function takeJunyiImportPending(): JunyiImportPending | null {
  const value = readJSON<JunyiImportPending>('session', PENDING_KEY);
  safeStorage.session.remove(PENDING_KEY);
  return value;
}
