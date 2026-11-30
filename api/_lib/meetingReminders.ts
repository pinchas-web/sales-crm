/**
 * תזכורת במייל יום לפני כל פגישה — אוטומטית.
 *
 * מי מפעיל: Vercel Cron פעם ביום (ראו vercel.json), דרך /api/state?route=meeting-reminders
 * (בלי פונקציה חדשה — Vercel Hobby מוגבל ל-12). אפשר גם ללחוץ "שליחה עכשיו" במסך הפגישות.
 *
 * דרך מה נשלח: כברירת מחדל ה-SMTP הקיים (api/_lib/mailer.ts — Gmail, כבר מוגדר בשביל השאלונים).
 * תזכורת היא מייל אישי ולא דיוור, אז אין צורך בקישור הסרה.
 * כשענף הדיוור (feat/email-marketing, Amazon SES) ימוזג — מחליפים את ה-mailer כאן
 * בעטיפה של emailSes.ts (אותו ממשק ReminderMailer), ושום דבר אחר לא משתנה.
 *
 * לא שולח פעמיים: כל פגישה שקיבלה תזכורת מסומנת ב-email_reminder_sent_at.
 */
import { supabaseAdmin } from './supabaseAdmin';
import { mailConfigured, sendMail } from './mailer';
import {
  addDays, dayLabel, DEFAULT_WA_TEMPLATE, fillTemplate, israelToday, meetingsOn,
  reminderVars, WA_TEMPLATE_KEY, type Meeting,
} from './meetings';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

export interface ReminderMailer {
  configured(): boolean;
  send(to: string, subject: string, html: string): Promise<'sent' | 'not_configured'>;
}

export const smtpMailer: ReminderMailer = {
  configured: mailConfigured,
  send: (to, subject, html) => sendMail({ to: [to], subject, html }),
};

export interface ReminderResult {
  date: string;
  sent: number;
  noEmail: number;
  failed: number;
  notConfigured: boolean;
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const linkify = (s: string) => s.replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}" style="color:#1d4ed8">${u}</a>`);

export function reminderEmailHtml(text: string): string {
  const body = text.split('\n').map(l => `<p style="margin:0 0 10px">${linkify(esc(l))}</p>`).join('');
  return `<!doctype html><html lang="he" dir="rtl"><body style="margin:0;background:#f6f3ee;padding:24px 12px">
<div dir="rtl" style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:28px 24px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#1f2937;text-align:right">
${body}
</div></body></html>`;
}

export function meetingFromDb(r: Row): Meeting {
  return {
    id: r.id, leadId: r.lead_id, clientId: r.client_id ?? undefined, productId: r.product_id ?? undefined,
    date: r.date, time: r.time ?? '', durationMin: r.duration_min ?? 60,
    place: r.place ?? undefined, link: r.link ?? undefined, status: r.status ?? 'scheduled',
    summary: r.summary ?? undefined, homework: r.homework ?? undefined,
    paymentStatus: r.payment_status ?? undefined, assignedTo: r.assigned_to ?? '',
    followUpTaskId: r.follow_up_task_id ?? undefined,
    waReminderSentAt: r.wa_reminder_sent_at ?? undefined,
    emailReminderSentAt: r.email_reminder_sent_at ?? undefined,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

/** שולח תזכורת לכל פגישה של מחר (בשעון ישראל) שעוד לא קיבלה תזכורת במייל */
export async function sendTomorrowReminders(
  opts: { now?: Date; mailer?: ReminderMailer } = {},
): Promise<ReminderResult> {
  const now = opts.now ?? new Date();
  const mailer = opts.mailer ?? smtpMailer;
  const today = israelToday(now);
  const date = addDays(today, 1);
  const result: ReminderResult = { date, sent: 0, noEmail: 0, failed: 0, notConfigured: !mailer.configured() };
  if (result.notConfigured) return result;

  const { data: rows, error } = await supabaseAdmin.from('meetings').select('*').eq('date', date);
  if (error) throw new Error(`meetings select: ${error.message}`);
  const due = meetingsOn((rows ?? []).map(meetingFromDb), date).filter(m => !m.emailReminderSentAt);
  if (!due.length) return result;

  const { data: leads } = await supabaseAdmin.from('leads').select('*').in('id', [...new Set(due.map(m => m.leadId))]);
  const leadById = new Map((leads ?? []).map((l: Row) => [l.id as string, l]));
  const { data: cfg } = await supabaseAdmin.from('crm_config').select('*').eq('id', '00000000-0000-0000-0000-000000000001').maybeSingle();
  const products = new Map(((cfg?.products ?? []) as Row[]).map(p => [p.id as string, p.name as string]));
  const template = ((cfg?.labels ?? {}) as Record<string, string>)[WA_TEMPLATE_KEY] || DEFAULT_WA_TEMPLATE;

  for (const m of due) {
    const lead = leadById.get(m.leadId);
    const to = String(lead?.email ?? '').trim();
    if (!to || !to.includes('@')) { result.noEmail++; continue; }
    const vars = reminderVars(m, String(lead?.name ?? ''), products.get(m.productId ?? '') ?? '', today);
    const text = fillTemplate(template, vars as unknown as Record<string, string>);
    try {
      await mailer.send(to, `תזכורת: פגישה ${dayLabel(m.date, today)} בשעה ${m.time}`, reminderEmailHtml(text));
      const { error: upErr } = await supabaseAdmin.from('meetings')
        .update({ email_reminder_sent_at: now.toISOString() }).eq('id', m.id);
      if (upErr) throw new Error(upErr.message);
      result.sent++;
    } catch (err) {
      console.error(`[meetings] reminder to meeting ${m.id} failed:`, err);
      result.failed++;
    }
  }
  console.log(`[meetings] reminders for ${date}: sent=${result.sent} noEmail=${result.noEmail} failed=${result.failed}`);
  return result;
}
