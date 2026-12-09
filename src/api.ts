/**
 * שכבת API — Supabase Auth + Vercel Serverless Functions.
 *
 * Auth: supabase.auth.signInWithPassword() → JWT
 * Data: fetch('/api/state') עם Authorization: Bearer <jwt>
 *
 * שני endpoints עיקריים:
 *   GET  /api/state  → קבלת AppState מסונן לפי תפקיד
 *   POST /api/state  → שמירת AppState עם ולידציית בעלות
 */
import { createClient } from '@supabase/supabase-js';
import type { StatePatch } from './sync';
import type { UserRole } from './types';
import type { ContractData, ContractRecord, ContractStatus } from '../api/_lib/contractTypes';
import type { QRecord } from '../api/_lib/questionnaireTypes';
import type { QuestionnaireId } from '../api/_lib/questionnaireDefs';
import type { Audience } from '../api/_lib/emailTemplate';

// ── Supabase client ──────────────────────────────────────────────────────────
// VITE_* משתנים נחשפים לדפדפן — anon key בלבד (לא service role!)

// בלאוויר השרת מגיש את הכתובת ואת המפתח הציבורי בזמן ריצה (/runtime-env.js). ב-Vercel: משתני VITE_ כרגיל.
const runtimeEnv = (globalThis as { __CRM_ENV?: { supabaseUrl?: string; supabaseAnonKey?: string } }).__CRM_ENV;
const supabaseUrl  = runtimeEnv?.supabaseUrl     ?? (import.meta.env.VITE_SUPABASE_URL as string);
const supabaseAnon = runtimeEnv?.supabaseAnonKey ?? (import.meta.env.VITE_SUPABASE_ANON_KEY as string);

// flowType: 'implicit' — מבטיח שקישורי שחזור סיסמא מכילים #type=recovery ב-URL
// כך ResetPasswordScreen מזוהה מיד עם הטעינה (ללא תלות ב-async events)
export const supabase = createClient(supabaseUrl, supabaseAnon, {
  auth: {
    flowType: 'implicit',
    persistSession: true,
    autoRefreshToken: true,
  },
});

// ── Headers עם Bearer JWT ────────────────────────────────────────────────────

async function authHeaders(): Promise<HeadersInit> {
  const { data: { session } } = await supabase.auth.getSession();
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${session?.access_token ?? ''}`,
  };
}

// ── API functions ─────────────────────────────────────────────────────────────

/**
 * טוען את ה-AppState מהשרת.
 * הServerless function מחזיר state מסונן לפי תפקיד המשתמש המחובר.
 * מחזיר null בהפעלה ראשונה — caller ישתמש ב-SEED_STATE.
 */
export async function apiLoadState(): Promise<unknown | null> {
  const res = await fetch('/api/state', {
    method: 'GET',
    headers: await authHeaders(),
  });

  if (!res.ok) {
    const err = new Error(`CRM API: GET /api/state failed - ${res.status} ${res.statusText}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }

  return res.json();
}

export async function apiForgotPassword(email: string): Promise<{ ok: true } | { error: string }> {
  try {
    const res = await fetch('/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        redirectTo: window.location.origin,
      }),
    });

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      return { error: 'password reset server is not running' };
    }

    const body = await res.json();
    if (!res.ok) return { error: body?.error ?? 'Could not send reset email' };
    return body;
  } catch {
    return { error: 'password reset server is not running' };
  }
}

/**
 * שומר לשרת רק את מה שהשתנה (ראו src/sync.ts).
 * הServerless function מאמת בעלות — נציג לא יכול לשמור נתונים של אחרים.
 *
 * NOTE: base64 data URLs נגרעים מ-thumbnails לפני השליחה —
 * הם יכולים להיות עשרות MB ולחרוג מה-4.5MB limit של Vercel.
 * thumbnails נשמרים ב-Supabase Storage ומוחלפים ב-URLs קצרים ב-handleFilesAccepted.
 */
export class SaveError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function apiSavePatch(patch: StatePatch): Promise<void> {
  type CI = Record<string, unknown> & { thumbnails?: string[] };
  const stripThumbs = (item: CI) => ({
    ...item,
    thumbnails: (item.thumbnails ?? []).filter(
      (t): t is string => typeof t === 'string' && !t.startsWith('data:'),
    ),
  });
  const ci = patch.changes.contentItems;
  const changes = ci
    ? {
        ...patch.changes,
        contentItems: {
          ...ci,
          upsert: (ci.upsert as CI[]).map(stripThumbs),
          update: (ci.update as CI[]).map(item => ('thumbnails' in item ? stripThumbs(item) : item)),
        },
      }
    : patch.changes;

  const res = await fetch('/api/state', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ patch: true, ...patch, changes }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(`[CRM] POST /api/state FAILED — ${res.status} ${res.statusText}`, body);
    throw new SaveError(res.status, `CRM save failed: ${res.status} ${res.statusText}`);
  }
}

/**
 * מחזיר את פרטי המשתמש המחובר לפי ה-JWT.
 * { crm_user_id, name, role }
 */
export async function apiGetCurrentUser(): Promise<{ crm_user_id: string; name: string; role: string } | null> {
  try {
    const res = await fetch('/api/auth/me', {
      headers: await authHeaders(),
    });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

/**
 * יצירת משתמש חדש (מנהל בלבד).
 * המנהל מגדיר ישירות את הסיסמא — אין צורך בקישור הגדרה נפרד.
 */
export async function apiCreateUser(params: {
  email: string;
  crm_user_id: string;
  role: UserRole;
  password: string;
}): Promise<{ auth_user_id: string } | { error: string }> {
  const res = await fetch('/api/users/create', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify(params),
  });
  return res.json();
}

/**
 * שינוי סיסמא של משתמש ע"י מנהל — ללא צורך במייל.
 */
export async function apiChangeUserPassword(
  crm_user_id: string,
  new_password: string,
): Promise<{ ok: true } | { error: string }> {
  const res = await fetch('/api/users/change-password', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ crm_user_id, new_password }),
  });
  return res.json();
}

export async function apiUpdateUser(params: {
  crm_user_id: string;
  email?: string;
  role?: UserRole;
}): Promise<{ ok: true } | { error: string }> {
  const res = await fetch('/api/users/update', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify(params),
  });
  return res.json();
}

/**
 * מחיקת משתמש (מנהל בלבד) — מוחק מ-Supabase Auth ו-crm_users.
 */
export async function apiDeleteUser(crm_user_id: string): Promise<{ ok: boolean } | { error: string }> {
  const res = await fetch('/api/users/delete', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ crm_user_id }),
  });
  return res.json();
}

// ── Course file storage ────────────────────────────────────────────────────────

const COURSE_FILES_BUCKET   = 'course-files';

/**
 * מעלה קובץ ל-Supabase Storage (bucket: course-files).
 * השרת נותן כתובת העלאה חתומה (רק למי שרשאי לערוך קורסים), והקובץ עולה ישר ל-Supabase.
 * מחזיר { fileKey, fileUrl } — או זורק שגיאה.
 */
export async function apiUploadCourseFile(
  file: File,
  folder = 'uploads',
): Promise<{ fileKey: string; fileUrl: string }> {
  const ext = (file.name.split('.').pop() ?? 'bin').toLowerCase();

  const res = await fetch('/api/storage/upload-url', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ folder, ext }),
  });
  if (!res.ok) throw new Error(`Upload failed: ${res.status === 403 ? 'אין הרשאה להעלות קבצים' : res.status}`);
  const { path, token, publicUrl } = await res.json() as { path: string; token: string; publicUrl: string };

  const { error } = await supabase.storage
    .from(COURSE_FILES_BUCKET)
    .uploadToSignedUrl(path, token, file);

  if (error) throw new Error(`Upload failed: ${error.message}`);

  return { fileKey: path, fileUrl: publicUrl };
}

/**
 * מעלה data URL (base64) כקובץ תמונה ל-Supabase Storage.
 * מחזיר URL ציבורי — קצר בהרבה מ-base64.
 * משמש להמרת thumbnails מ-base64 ל-Storage URLs לפני השמירה בבסיס הנתונים.
 */
export async function apiUploadThumbnailDataUrl(
  dataUrl: string,
  folder: string,
): Promise<string> {
  const res  = await fetch(dataUrl);
  const blob = await res.blob();
  const ext  = blob.type === 'image/png' ? 'png' : 'jpg';
  const file = new File([blob], `thumb.${ext}`, { type: blob.type });
  const { fileUrl } = await apiUploadCourseFile(file, folder);
  return fileUrl;
}

/**
 * מוריד קובץ קורס מ-Supabase Storage לפי fileKey.
 * משמש לרענון previews של מצגות קיימות בלי להסתמך על URL ציבורי.
 */
export async function apiDownloadCourseFile(fileKey: string): Promise<Blob> {
  const { data, error } = await supabase.storage
    .from(COURSE_FILES_BUCKET)
    .download(fileKey);

  if (error || !data) {
    throw new Error(`Download failed: ${error?.message ?? 'Unknown error'}`);
  }

  return data;
}

// ── הסכמים דיגיטליים ───────────────────────────────────────────────────────────


export interface ContractSummary {
  token: string; clientId: string; status: ContractStatus;
  createdAt: string; viewedAt?: string; signedAt?: string;
}

async function contractsCall<T>(init: RequestInit & { query?: string } = {}): Promise<T> {
  const res = await fetch(`/api/contracts${init.query ?? ''}`, { ...init, headers: await authHeaders() });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `שגיאה ${res.status}`);
  return body as T;
}

export async function apiListContractSummaries(): Promise<ContractSummary[]> {
  return (await contractsCall<{ contracts: ContractSummary[] }>()).contracts;
}

export async function apiListClientContracts(clientId: string): Promise<ContractRecord[]> {
  return (await contractsCall<{ contracts: ContractRecord[] }>({ query: `?clientId=${encodeURIComponent(clientId)}` })).contracts;
}

export async function apiCreateContract(p: { clientId: string; leadId?: string; productId?: string; data: ContractData }): Promise<ContractRecord> {
  return (await contractsCall<{ contract: ContractRecord }>({ method: 'POST', body: JSON.stringify({ action: 'create', ...p }) })).contract;
}

export async function apiUpdateContract(token: string, data: ContractData): Promise<ContractRecord> {
  return (await contractsCall<{ contract: ContractRecord }>({ method: 'POST', body: JSON.stringify({ action: 'update', token, data }) })).contract;
}

export async function apiCancelContract(token: string): Promise<ContractRecord> {
  return (await contractsCall<{ contract: ContractRecord }>({ method: 'POST', body: JSON.stringify({ action: 'cancel', token }) })).contract;
}

export async function apiContractPdfUrl(token: string): Promise<string> {
  return (await contractsCall<{ url: string }>({ query: `?pdf=${token}` })).url;
}

// ── שאלונים ללקוחות ───────────────────────────────────────────────────────────

async function qCall<T>(init: RequestInit & { query?: string } = {}): Promise<T> {
  const res = await fetch(`/api/questionnaires${init.query ?? ''}`, { ...init, headers: await authHeaders() });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error === 'server_error' ? 'שגיאה בשרת. נסו שוב בעוד רגע.' : body?.error ?? `שגיאה ${res.status}`);
  return body as T;
}

export async function apiListLeadQuestionnaires(leadId: string): Promise<QRecord[]> {
  return (await qCall<{ items: QRecord[] }>({ query: `?leadId=${encodeURIComponent(leadId)}` })).items;
}
export async function apiQuestionnaireConfig(): Promise<{ mail: boolean; drive: boolean; ai: boolean }> {
  return qCall({ query: '?config=1' });
}
export async function apiCreateQuestionnaire(p: { leadId: string; clientId?: string; qid: QuestionnaireId }): Promise<QRecord> {
  return (await qCall<{ item: QRecord }>({ method: 'POST', body: JSON.stringify({ action: 'create', ...p }) })).item;
}
export async function apiSendQuestionnaireLinks(p: { leadId: string; tokens: string[]; to?: string }): Promise<{ items: QRecord[]; to: string }> {
  return qCall({ method: 'POST', body: JSON.stringify({ action: 'sendLinks', ...p }) });
}
export async function apiCancelQuestionnaire(token: string): Promise<QRecord> {
  return (await qCall<{ item: QRecord }>({ method: 'POST', body: JSON.stringify({ action: 'cancel', token }) })).item;
}
export async function apiRetryQuestionnaire(token: string, what?: ('summary' | 'email' | 'drive')[]): Promise<QRecord> {
  return (await qCall<{ item: QRecord }>({ method: 'POST', body: JSON.stringify({ action: 'retry', token, what }) })).item;
}
export async function apiAttachQuestionnairePdf(token: string, pdfBase64: string): Promise<QRecord> {
  return (await qCall<{ item: QRecord }>({ method: 'POST', body: JSON.stringify({ action: 'attachPdf', token, pdfBase64 }) })).item;
}
export async function apiDeleteQuestionnaire(token: string): Promise<void> {
  await qCall({ method: 'POST', body: JSON.stringify({ action: 'delete', token }) });
}
export async function apiQuestionnairePdfUrl(token: string): Promise<string> {
  return (await qCall<{ url: string }>({ query: `?pdf=${token}` })).url;
}

// ── פגישות: שליחת תזכורות במייל לפגישות של מחר (מה שה-Cron עושה כל יום) ──────
export interface MeetingReminderResult { date: string; sent: number; noEmail: number; failed: number; notConfigured: boolean }
export async function apiSendMeetingReminders(): Promise<MeetingReminderResult> {
  const res = await fetch('/api/state?route=meeting-reminders', { method: 'POST', headers: await authHeaders() });
  if (!res.ok) throw new Error(`reminders: ${res.status}`);
  return res.json();
}

// ── דיוור במייל ───────────────────────────────────────────────────────────────
// מוגש דרך /api/marketing-generate?route=email (ראו api/_lib/emailHandler.ts)

export type CampaignStatus = 'draft' | 'sending' | 'paused' | 'sent';

export interface EmailCampaign {
  id: string;
  name: string;
  subject: string;
  preheader: string;
  body: string;
  audience: Audience;
  status: CampaignStatus;
  total: number;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface CampaignStats {
  total: number; queued: number; sending: number; sent: number; failed: number; uncertain: number;
  delivered: number; opened: number; clicked: number; bounced: number; complained: number; unsubscribed: number;
}

export interface EmailConfig {
  configured: boolean;
  canSend: boolean;
  fromEmail: string;
  fromName: string;
  hasContact: boolean;
  tracking: boolean;
  webhookUrl?: string;
}

async function emailCall<T>(init: RequestInit & { query?: string } = {}): Promise<T> {
  const res = await fetch(`/api/marketing-generate?route=email${init.query ?? ''}`, { ...init, headers: await authHeaders() });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.error === 'server_error' ? 'שגיאה בשרת. נסו שוב בעוד רגע.' : body?.error ?? `שגיאה ${res.status}`) as Error & { count?: number };
    if (typeof body?.count === 'number') err.count = body.count;
    throw err;
  }
  return body as T;
}

const emailPost = <T>(body: Record<string, unknown>) => emailCall<T>({ method: 'POST', body: JSON.stringify(body) });

export const emailApi = {
  config: () => emailCall<EmailConfig>({ query: '&config=1' }),
  list: async () => (await emailCall<{ items: EmailCampaign[] }>({ query: '&list=1' })).items,
  get: (id: string) => emailCall<{ campaign: EmailCampaign; stats: CampaignStats | null; failures: { email: string; status: string; error: string }[] }>({ query: `&campaign=${encodeURIComponent(id)}` }),
  save: async (campaign: Partial<EmailCampaign>) => (await emailPost<{ campaign: EmailCampaign }>({ action: 'save', campaign })).campaign,
  remove: (id: string) => emailPost<{ ok: true }>({ action: 'delete', id }),
  audience: (audience: Audience) => emailPost<{ count: number; suppressedCount: number; invalidCount: number; sample: { email: string; name: string }[] }>({ action: 'audience', audience }),
  test: (p: { to: string[]; subject: string; preheader: string; body: string; testName?: string }) => emailPost<{ ok: true; to: string[] }>({ action: 'test', ...p }),
  start: (id: string, expectedCount: number) => emailPost<{ ok: true; total: number }>({ action: 'start', id, expectedCount }),
  batch: (id: string) => emailPost<{ sent: number; failed: number; status: CampaignStatus; stats: CampaignStats }>({ action: 'batch', id }),
  pause: (id: string) => emailPost<{ ok: true; status: CampaignStatus }>({ action: 'pause', id }),
  resume: (id: string) => emailPost<{ ok: true; status: CampaignStatus }>({ action: 'resume', id }),
  suppressions: () => emailCall<{ total: number; byReason: Record<string, number>; recent: { email: string; reason: string; detail: string; created_at: string }[]; subscribers: number }>({ query: '&suppressions=1' }),
  importList: (p: { text: string; consent: string; listName: string }) => emailPost<{ imported: number; bad: string[]; badCount: number }>({ action: 'import', ...p }),
  suppress: (email: string) => emailPost<{ ok: true }>({ action: 'suppress', email }),
  unsuppress: (email: string) => emailPost<{ ok: true }>({ action: 'unsuppress', email }),
};
