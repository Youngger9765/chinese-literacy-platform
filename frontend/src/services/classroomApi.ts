/**
 * Classroom API service -- teacher classroom management.
 * Follows the same pattern as authApi.ts.
 */

import { onApiUnauthorized } from './sessionGuard';
import { API_BASE } from './apiConfig';


// --- Response types ---

export interface ClassroomResponse {
  id: number;
  name: string;
  school_id: number;
  teacher_id: number;
  grade: number | null;
  is_active: boolean;
  created_at: string;
  student_count: number;
  /** 真人 PK（同學配對對戰）班級開關 — issue #3586 §7.4，預設 false。
   * AI PK（挑戰文學家）沒有對應欄位：永遠開放，不受班級設定影響。 */
  pk_human: boolean;
  /** 跨班賽季（league）班級開關 — issue #3607，預設 false。向下相容：已有
   * 歷史使用紀錄（真的建立過隊伍／賽季）的班級即使沒有這個 key 也會是 true。 */
  league: boolean;
  /** 課堂搶答（live_quiz）班級開關 — issue #3607，預設 false，向下相容規則同上。 */
  live_quiz: boolean;
}

export interface StudentInClassroomResponse {
  id: number;
  name: string;
  email: string;
  enrolled_at: string;
  /** #3818: true only for the account's recorded password teacher (the
   * teacher who created it via batch-create / CSV / Junyi import), or a
   * system_admin. Drives whether the reset-password button is shown.
   * Optional (not required) so existing test fixtures that predate this
   * field keep compiling; treat missing/false identically -- fail closed,
   * don't show the button. */
  can_reset_password?: boolean;
  /** #3826: per-classroom-enrollment seat number. null/undefined means "not
   * assigned yet" -- the frontend falls back to the row's array index. */
  seat_number?: number | null;
}

export interface ResetPasswordResult {
  username: string;
  email: string;
  password: string;
}

export interface ClassroomDetailResponse extends ClassroomResponse {
  students: StudentInClassroomResponse[];
  join_code?: string | null;
  school_name?: string | null;
}

export interface ClassroomListResponse {
  items: ClassroomResponse[];
  total: number;
}

// --- Error class ---

export class ClassroomApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ClassroomApiError';
    this.status = status;
  }
}

// --- Helpers ---

function authHeaders(token: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    onApiUnauthorized(res);
    let message = `Request failed: ${res.status}`;
    try {
      const body = await res.json();
      message = body.detail ?? body.message ?? message;
    } catch {
      // ignore JSON parse errors
    }
    throw new ClassroomApiError(message, res.status);
  }
  return res.json() as Promise<T>;
}

// --- API functions ---

export async function createClassroom(
  token: string,
  data: { name: string; school_id: number; grade?: number; teacher_id?: number },
): Promise<ClassroomResponse> {
  const res = await fetch(`${API_BASE}/api/classrooms`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(data),
  });
  return handleResponse<ClassroomResponse>(res);
}

/** @deprecated Use createClassroom instead -- same endpoint, kept for backward compatibility. */
export const createClassroomAdmin = createClassroom;

export async function listMyClassrooms(
  token: string,
  params?: { limit?: number; offset?: number },
): Promise<ClassroomListResponse> {
  const query = new URLSearchParams();
  if (params?.limit != null) query.set('limit', String(params.limit));
  if (params?.offset != null) query.set('offset', String(params.offset));

  const qs = query.toString();
  const url = `${API_BASE}/api/classrooms${qs ? `?${qs}` : ''}`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handleResponse<ClassroomListResponse>(res);
}

export async function getClassroomDetail(
  token: string,
  classroomId: number,
): Promise<ClassroomDetailResponse> {
  const res = await fetch(`${API_BASE}/api/classrooms/${classroomId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handleResponse<ClassroomDetailResponse>(res);
}

export async function updateClassroom(
  token: string,
  classroomId: number,
  data: { name?: string; grade?: number; is_active?: boolean },
): Promise<ClassroomResponse> {
  const res = await fetch(`${API_BASE}/api/classrooms/${classroomId}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(data),
  });
  return handleResponse<ClassroomResponse>(res);
}

export interface ClassroomFeatureSettingsResponse {
  pk_human: boolean;
  league: boolean;
  live_quiz: boolean;
}

/** @deprecated kept for any stray caller — prefer ClassroomFeatureSettingsResponse. */
export type ClassroomPkSettingsResponse = ClassroomFeatureSettingsResponse;

/** PATCH /classrooms/{id}/pk-settings — issue #3586 §7.4, extended by issue
 * #3607 to carry all three per-classroom feature switches on one endpoint
 * (route path kept as `/pk-settings` for backward compat). Teacher-only
 * (owner/co-teacher with edit rights); server re-checks ownership itself,
 * this is just the HTTP call. Only the keys actually present in `data` are
 * written server-side (merge, not overwrite) — omit a key to leave it
 * untouched rather than passing its current value back. */
export async function updateClassroomFeatureSettings(
  token: string,
  classroomId: number,
  data: { pk_human?: boolean; league?: boolean; live_quiz?: boolean },
): Promise<ClassroomFeatureSettingsResponse> {
  const res = await fetch(`${API_BASE}/api/classrooms/${classroomId}/pk-settings`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(data),
  });
  return handleResponse<ClassroomFeatureSettingsResponse>(res);
}

/** @deprecated use updateClassroomFeatureSettings — kept so any stray
 * caller of the single-switch form keeps working. */
export async function updateClassroomPkSettings(
  token: string,
  classroomId: number,
  pkHuman: boolean,
): Promise<ClassroomPkSettingsResponse> {
  return updateClassroomFeatureSettings(token, classroomId, { pk_human: pkHuman });
}

export async function addStudent(
  token: string,
  classroomId: number,
  studentId: number,
): Promise<StudentInClassroomResponse> {
  const res = await fetch(`${API_BASE}/api/classrooms/${classroomId}/students`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ student_id: studentId }),
  });
  return handleResponse<StudentInClassroomResponse>(res);
}

export async function removeStudent(
  token: string,
  classroomId: number,
  studentId: number,
): Promise<{ message: string }> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/${studentId}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  return handleResponse<{ message: string }>(res);
}

// --- Move student between two of the caller's own classrooms (#3819) ---

export interface MoveStudentResult {
  student_id: number;
  from_classroom_id: number;
  to_classroom_id: number;
  enrolled_at: string;
}

export async function moveStudent(
  token: string,
  fromClassroomId: number,
  studentId: number,
  toClassroomId: number,
): Promise<MoveStudentResult> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${fromClassroomId}/students/${studentId}/move`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ to_classroom_id: toClassroomId }),
    },
  );
  return handleResponse<MoveStudentResult>(res);
}

// --- Batch-remove students from a classroom (#3821) ---

export interface BatchRemoveStudentsResult {
  removed_count: number;
  not_found_ids: number[];
}

export async function batchRemoveStudents(
  token: string,
  classroomId: number,
  studentIds: number[],
): Promise<BatchRemoveStudentsResult> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/batch-remove`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ student_ids: studentIds }),
    },
  );
  return handleResponse<BatchRemoveStudentsResult>(res);
}

// --- Rename student / seat number (#3826) ---
// Both edit the SAME enrollment row/account surfaced via StudentInClassroomResponse,
// never the login username/email.

export async function renameStudent(
  token: string,
  classroomId: number,
  studentId: number,
  name: string,
): Promise<StudentInClassroomResponse> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/${studentId}/name`,
    {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ name }),
    },
  );
  return handleResponse<StudentInClassroomResponse>(res);
}

export async function setStudentSeatNumber(
  token: string,
  classroomId: number,
  studentId: number,
  seatNumber: number | null,
): Promise<StudentInClassroomResponse> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/${studentId}/seat`,
    {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ seat_number: seatNumber }),
    },
  );
  return handleResponse<StudentInClassroomResponse>(res);
}

// --- Batch seat-number assignment (#3992, Junyi-parity "新增座號" dialog) ---
// Deliberately NOT N sequential setStudentSeatNumber calls -- swapping or
// rotating seats that are already taken can transiently collide with the
// backend's unique constraint mid-sequence even though the FINAL layout has
// no duplicates. The backend applies the whole batch in one transaction.

export interface SeatAssignment {
  student_id: number;
  seat_number: number | null;
}

export interface BatchSetSeatNumbersResult {
  updated: StudentInClassroomResponse[];
}

export async function batchSetSeatNumbers(
  token: string,
  classroomId: number,
  assignments: SeatAssignment[],
): Promise<BatchSetSeatNumbersResult> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/seats`,
    {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ assignments }),
    },
  );
  return handleResponse<BatchSetSeatNumbersResult>(res);
}

// --- Delete classroom ---

export async function deleteClassroom(token: string, classroomId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/classrooms/${classroomId}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  if (!res.ok) {
    onApiUnauthorized(res);
    let message = `Request failed: ${res.status}`;
    try {
      const body = await res.json();
      message = body.detail ?? body.message ?? message;
    } catch {
      // ignore JSON parse errors
    }
    throw new ClassroomApiError(message, res.status);
  }
}

export async function resetStudentPassword(
  token: string,
  classroomId: number,
  studentId: number,
): Promise<ResetPasswordResult> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/${studentId}/reset-password`,
    {
      method: 'POST',
      headers: authHeaders(token),
    },
  );
  return handleResponse<ResetPasswordResult>(res);
}

// --- Regenerate join code ---

export async function regenerateClassroomCode(
  token: string,
  classroomId: number,
): Promise<{ join_code: string }> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/regenerate-code`,
    {
      method: 'POST',
      headers: authHeaders(token),
    },
  );
  return handleResponse<{ join_code: string }>(res);
}

// --- Search students not in classroom ---

export interface StudentSearchResult {
  id: number;
  name: string;
  email: string;
}

export async function searchStudentsForClassroom(
  token: string,
  classroomId: number,
  query: string,
): Promise<StudentSearchResult[]> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/search`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ query }),
    },
  );
  return handleResponse<StudentSearchResult[]>(res);
}

// --- Join classroom by code (student) ---

export async function joinClassroomByCode(
  token: string,
  joinCode: string,
): Promise<ClassroomResponse> {
  const res = await fetch(`${API_BASE}/api/classrooms/join`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ join_code: joinCode }),
  });
  return handleResponse<ClassroomResponse>(res);
}

// --- Preview classroom by code, no enrollment side effect (#3081) ---
//
// The QR flow lands a student on /join with the code already filled in.
// Before that turns into an actual `joinClassroomByCode` call, the page
// shows which classroom the code belongs to -- scanning the wrong
// projector, or an old photographed QR, should not silently enroll anyone.

export interface ClassroomJoinPreview {
  id: number;
  name: string;
}

export async function previewClassroomByCode(
  token: string,
  joinCode: string,
): Promise<ClassroomJoinPreview> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/join-preview?code=${encodeURIComponent(joinCode)}`,
    {
      method: 'GET',
      headers: authHeaders(token),
    },
  );
  return handleResponse<ClassroomJoinPreview>(res);
}

// --- Batch create students ---

export interface BatchStudentInput {
  name: string;
  seat_number?: string;
}

export interface BatchCreateResult {
  created: {
    name: string;
    seat_number: string;
    username: string;
    password: string;
    user_id: number;
  }[];
  // Backend returns objects (BatchStudentError), not strings.
  errors: { name: string; seat_number: string; error: string }[];
}

export async function batchCreateStudents(
  token: string,
  classroomId: number,
  students: BatchStudentInput[],
): Promise<BatchCreateResult> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/batch`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ students }),
    },
  );
  return handleResponse<BatchCreateResult>(res);
}

// --- Batch create students by account prefix (Junyi-parity, #3991) ---
//
// Teacher picks ONE account-name prefix + ONE shared initial password +
// a count, instead of naming each student -- the system creates
// `{prefix}01`..`{prefix}NN` and shares the same password. Returns the
// SAME shape as batchCreateStudents so callers (TeacherDashboard's
// 建立新班級 flow, ClassroomDetail's credential-card display) don't need
// a second result type.

export interface BatchByPrefixInput {
  prefix: string;
  password: string;
  count: number;
}

export async function batchCreateStudentsByPrefix(
  token: string,
  classroomId: number,
  input: BatchByPrefixInput,
): Promise<BatchCreateResult> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/batch-by-prefix`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(input),
    },
  );
  return handleResponse<BatchCreateResult>(res);
}

// --- CSV Upload ---

export interface CsvUploadError {
  name: string;
  seat_number: string;
  error: string;
}

export interface CsvUploadResult {
  created_count: number;
  skipped_count: number;
  errors: CsvUploadError[];
  created: {
    name: string;
    seat_number: string;
    username: string;
    password: string;
    user_id: number;
  }[];
  warnings: string[];
}

export async function uploadCsvStudents(
  token: string,
  classroomId: number,
  file: File,
): Promise<CsvUploadResult> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/students/upload-csv`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    },
  );
  return handleResponse<CsvUploadResult>(res);
}

// --- Co-teaching API (#3820: editor/viewer roles + invite accept/reject) ---

export type CoTeacherRole = 'editor' | 'viewer';
export type CoTeacherStatus = 'pending' | 'accepted';

export interface ClassroomTeacherResponse {
  id: number;
  classroom_id: number;
  teacher_id: number;
  teacher_name: string;
  teacher_email: string;
  role: 'primary' | CoTeacherRole;
  status: CoTeacherStatus;
  invited_at: string;
  accepted_at: string | null;
}

export interface PendingInvitationResponse {
  classroom_teacher_id: number; // ClassroomTeacher.id -- informational only
  classroom_id: number;
  teacher_id: number; // the invitee's own user id -- use this in accept/reject URLs
  classroom_name: string;
  role: CoTeacherRole;
  invited_by_name: string;
  invited_at: string;
}

export async function listClassroomTeachers(
  token: string,
  classroomId: number,
): Promise<ClassroomTeacherResponse[]> {
  const res = await fetch(`${API_BASE}/api/classrooms/${classroomId}/teachers`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handleResponse<ClassroomTeacherResponse[]>(res);
}

export async function inviteCoTeacher(
  token: string,
  classroomId: number,
  email: string,
  role: CoTeacherRole,
): Promise<ClassroomTeacherResponse> {
  const res = await fetch(`${API_BASE}/api/classrooms/${classroomId}/teachers`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ email, role }),
  });
  return handleResponse<ClassroomTeacherResponse>(res);
}

export async function updateCoTeacherRole(
  token: string,
  classroomId: number,
  teacherId: number,
  role: CoTeacherRole,
): Promise<ClassroomTeacherResponse> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/teachers/${teacherId}`,
    {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ role }),
    },
  );
  return handleResponse<ClassroomTeacherResponse>(res);
}

export async function acceptCoTeacherInvitation(
  token: string,
  classroomId: number,
  teacherId: number,
): Promise<ClassroomTeacherResponse> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/teachers/${teacherId}/accept`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  return handleResponse<ClassroomTeacherResponse>(res);
}

/** Pending invitations addressed to the current user, across all classrooms.
 * A pending invitee has no read access to the classroom itself yet (#3820),
 * so this is the only way the UI can show them their own invite. */
export async function listMyPendingInvitations(
  token: string,
): Promise<PendingInvitationResponse[]> {
  const res = await fetch(`${API_BASE}/api/co-teaching/invitations`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handleResponse<PendingInvitationResponse[]>(res);
}

/** Removes a co-teacher. Also doubles as: reject (invitee, while pending),
 * revoke (owner, while pending), and leave (invitee, once accepted) -- all
 * the same DELETE endpoint, just invoked by a different actor/state. */
export async function removeCoTeacher(
  token: string,
  classroomId: number,
  teacherId: number,
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/classrooms/${classroomId}/teachers/${teacherId}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok && res.status !== 204) {
    await handleResponse<void>(res);
  }
}

export function downloadCsvTemplate(token: string): void {
  const url = `${API_BASE}/api/classrooms/csv-template`;
  fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    .then((res) => res.blob())
    .then((blob) => {
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = 'student-import-template.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    });
}

// --- Junyi class/student import (#3380) ---

export interface JunyiImportableClass {
  junyi_class_id: string;
  class_name: string;
  class_code: string | null;
  student_count: number;
  already_imported: boolean;
}

export interface JunyiImportClassesResult {
  linked: boolean;
  /** #4109: the teacher must approve on Junyi first; `classes` is empty until then. */
  authorization_required?: boolean;
  classes: JunyiImportableClass[];
}

/** #4109: what the backend returns once the teacher has approved on Junyi. */
export interface JunyiAuthorizationResult {
  classes: JunyiImportableClass[];
  /** Sealed by the backend; null when there is no class left to import. */
  import_session: string | null;
}

export interface JunyiImportResult {
  added_students: number;
  skipped_existing_students: number;
  classes_created: number;
  classes_reused: number;
}

export async function listJunyiImportableClasses(
  token: string,
  schoolId: number,
): Promise<JunyiImportClassesResult> {
  const res = await fetch(`${API_BASE}/api/classrooms/junyi-import/classes?school_id=${schoolId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handleResponse<JunyiImportClassesResult>(res);
}

export async function importJunyiClasses(
  token: string,
  schoolId: number,
  junyiClassIds: string[],
  importSession?: string,
): Promise<JunyiImportResult> {
  const res = await fetch(`${API_BASE}/api/classrooms/junyi-import/import`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({
      school_id: schoolId,
      junyi_class_ids: junyiClassIds,
      import_session: importSession,
    }),
  });
  return handleResponse<JunyiImportResult>(res);
}

export async function startJunyiAuthorization(
  token: string,
  schoolId: number,
): Promise<{ authorization_url: string; pending: string }> {
  const res = await fetch(`${API_BASE}/api/classrooms/junyi-import/authorization`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ school_id: schoolId }),
  });
  return handleResponse(res);
}

export async function completeJunyiAuthorization(
  token: string,
  schoolId: number,
  callback: { pending: string; code: string; state: string; iss: string },
): Promise<JunyiAuthorizationResult> {
  const res = await fetch(`${API_BASE}/api/classrooms/junyi-import/authorization/complete`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ school_id: schoolId, ...callback }),
  });
  return handleResponse<JunyiAuthorizationResult>(res);
}

// --- Export classroom report as CSV (#235) ---

export function exportClassroomReport(token: string, classroomId: number): void {
  const url = `${API_BASE}/api/teacher/classrooms/${classroomId}/export`;
  fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    .then((res) => {
      if (!res.ok) {
        onApiUnauthorized(res);
        throw new Error(`Export failed: ${res.status}`);
      }
      return res.blob();
    })
    .then((blob) => {
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `classroom-${classroomId}-report-${today}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    })
    .catch((err) => {
      console.error('Failed to export classroom report:', err);
    });
}
