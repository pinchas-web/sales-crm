/**
 * דיוור דרך Amazon SES — שליחה, קישורי הסרה חתומים, ואירועים שחוזרים מ-Amazon (SNS).
 *
 * משתני סביבה ב-Vercel (ראו docs/email/README.md):
 *   SES_SMTP_HOST          — למשל email-smtp.eu-central-1.amazonaws.com
 *   SES_SMTP_PORT          — ברירת מחדל 465
 *   SES_SMTP_USER / SES_SMTP_PASS — פרטי SMTP שנוצרים במסך SES
 *   MARKETING_FROM_EMAIL   — הכתובת השולחת, למשל news@pinchashorvitz.co.il
 *   MARKETING_FROM_NAME    — ברירת מחדל "פנחס הורביץ"
 *   MARKETING_REPLY_TO     — לאן חוזרות תשובות (לא חובה)
 *   MARKETING_SENDER_CONTACT — כתובת / טלפון לתחתית המייל (החוק מחייב פרטי שולח)
 *   SES_CONFIGURATION_SET  — שם ה-Configuration Set (מדידת פתיחות והקלקות, וחזרות)
 *   APP_URL                — כתובת ה-CRM (לקישורי הסרה ולוגו)
 */
import { createHmac, createVerify, timingSafeEqual } from 'node:crypto';
import { createTransport, type Transporter } from 'nodemailer';

export const EMAIL_ROUTE = '/api/marketing-generate?route=email';

export function sesConfigured(): boolean {
  return !!(process.env.SES_SMTP_HOST && process.env.SES_SMTP_USER && process.env.SES_SMTP_PASS && process.env.MARKETING_FROM_EMAIL);
}

export function senderInfo() {
  return {
    fromEmail: process.env.MARKETING_FROM_EMAIL || '',
    fromName: process.env.MARKETING_FROM_NAME || 'פנחס הורביץ',
    replyTo: process.env.MARKETING_REPLY_TO || '',
    contact: process.env.MARKETING_SENDER_CONTACT || process.env.MARKETING_REPLY_TO || process.env.MARKETING_FROM_EMAIL || '',
    configurationSet: process.env.SES_CONFIGURATION_SET || '',
  };
}

// ─── סודות ───────────────────────────────────────────────────────────────────
// נגזרים ממפתח השרת של Supabase, כדי שלא צריך להגדיר עוד משתנה. אפשר לעקוף עם EMAIL_SECRET.

function secret(purpose: string): Buffer {
  const base = process.env.EMAIL_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!base) throw new Error('no secret available for email tokens');
  return createHmac('sha256', base).update(`email-marketing:${purpose}`).digest();
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** טוקן הסרה: מייל + מזהה המשלוח, חתום. לא פג תוקף (החוק: הסרה חייבת לעבוד תמיד). */
export function unsubscribeToken(email: string, sendId = '-'): string {
  const body = `${b64u(email)}.${sendId}`;
  const sig = createHmac('sha256', secret('unsubscribe')).update(body).digest('base64url').slice(0, 32);
  return `${body}.${sig}`;
}

export function verifyUnsubscribeToken(token: unknown): { email: string; sendId: string | null } | null {
  if (typeof token !== 'string' || token.length > 600) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [e, sendId, sig] = parts;
  const expected = createHmac('sha256', secret('unsubscribe')).update(`${e}.${sendId}`).digest('base64url').slice(0, 32);
  if (!safeEqual(sig, expected)) return null;
  const email = Buffer.from(e, 'base64url').toString('utf8');
  if (!email.includes('@')) return null;
  return { email, sendId: /^[0-9a-f-]{36}$/i.test(sendId) ? sendId : null };
}

/** הסיסמה שמופיעה בכתובת ה-webhook שמגדירים ב-Amazon SNS */
export function webhookKey(): string {
  return createHmac('sha256', secret('sns-webhook')).update('v1').digest('base64url').slice(0, 32);
}

export function checkWebhookKey(k: unknown): boolean {
  return typeof k === 'string' && safeEqual(k, webhookKey());
}

// ─── שליחה ───────────────────────────────────────────────────────────────────

export interface OutgoingMail {
  to: string;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
  sendId?: string;
  campaignId?: string;
}

let transporter: Transporter | null = null;

function transport(): Transporter {
  if (!transporter) {
    const port = Number(process.env.SES_SMTP_PORT || 465);
    transporter = createTransport({
      host: process.env.SES_SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SES_SMTP_USER, pass: process.env.SES_SMTP_PASS },
      pool: true,
      maxConnections: 3,
      // מכסת SES בתחילת הדרך: 14 מיילים בשנייה. נשארים מתחת
      rateDelta: 1000,
      rateLimit: 10,
    });
  }
  return transporter;
}

/** שולח מייל אחד. מחזיר את מזהה ההודעה של Amazon (כדי לחבר אליו אירועי פתיחה / חזרה) */
export async function sendMarketingMail(m: OutgoingMail): Promise<string | null> {
  const s = senderInfo();
  const headers: Record<string, string> = {
    'List-Unsubscribe': `<${m.unsubscribeUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
  if (s.configurationSet) headers['X-SES-CONFIGURATION-SET'] = s.configurationSet;
  if (m.sendId) headers['X-CRM-Send'] = m.sendId;
  if (m.campaignId) headers['X-SES-MESSAGE-TAGS'] = `campaign=${m.campaignId.replace(/[^A-Za-z0-9_-]/g, '')}`;

  const info = await transport().sendMail({
    from: { name: s.fromName, address: s.fromEmail },
    to: m.to,
    replyTo: s.replyTo || undefined,
    subject: m.subject,
    html: m.html,
    text: m.text,
    headers,
  });
  return parseSesMessageId(info?.response);
}

/** תשובת SES ב-SMTP: "250 Ok 0107018c1234abcd-...-000000" */
export function parseSesMessageId(response: unknown): string | null {
  if (typeof response !== 'string') return null;
  return response.match(/\bOk\s+([0-9a-zA-Z-]+)/)?.[1] ?? null;
}

// ─── אירועים מ-Amazon (SNS) ──────────────────────────────────────────────────

export interface SnsEnvelope {
  Type: string;
  MessageId: string;
  Token?: string;
  TopicArn: string;
  Subject?: string;
  Message: string;
  SubscribeURL?: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
}

const CERT_URL_RE = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?\/[^?#]+\.pem$/;
const SUBSCRIBE_URL_RE = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?\//;
const certCache = new Map<string, string>();

export function parseSnsBody(body: unknown): SnsEnvelope | null {
  let o: unknown = body;
  if (typeof body === 'string') { try { o = JSON.parse(body); } catch { return null; } }
  if (Buffer.isBuffer(body)) { try { o = JSON.parse(body.toString('utf8')); } catch { return null; } }
  const e = o as SnsEnvelope;
  if (!e || typeof e !== 'object' || typeof e.Type !== 'string' || typeof e.Signature !== 'string') return null;
  return e;
}

export function snsStringToSign(e: SnsEnvelope): string {
  const keys = e.Type === 'Notification'
    ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
    : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  const rec = e as unknown as Record<string, unknown>;
  return keys.filter(k => rec[k] !== undefined && rec[k] !== null).map(k => `${k}\n${rec[k]}\n`).join('');
}

/** בודק שההודעה באמת נחתמה על ידי Amazon (אחרת כל אחד היה יכול "להסיר" נמענים) */
export async function verifySns(e: SnsEnvelope, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!CERT_URL_RE.test(e.SigningCertURL)) return false;
  let cert = certCache.get(e.SigningCertURL);
  if (!cert) {
    const r = await fetchImpl(e.SigningCertURL);
    if (!r.ok) return false;
    cert = await r.text();
    certCache.set(e.SigningCertURL, cert);
  }
  const algo = e.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1';
  try {
    return createVerify(algo).update(snsStringToSign(e), 'utf8').verify(cert, e.Signature, 'base64');
  } catch {
    return false;
  }
}

export function isSafeSubscribeUrl(u: unknown): u is string {
  return typeof u === 'string' && SUBSCRIBE_URL_RE.test(u);
}

export type SesEventKind = 'delivered' | 'opened' | 'clicked' | 'bounced' | 'complained' | 'other';

export interface SesEvent {
  kind: SesEventKind;
  messageId: string | null;
  sendId: string | null;
  /** כתובות שצריך להוסיף לרשימת ההסרה */
  suppress: { email: string; reason: 'bounced' | 'complained'; detail: string }[];
  at: string;
}

/** הודעת SES (בתוך SNS) → אירוע אחד. תומך גם ב-Event Publishing וגם ב-Notifications */
export function parseSesEvent(message: string): SesEvent | null {
  let m: Record<string, unknown>;
  try { m = JSON.parse(message); } catch { return null; }
  const type = String(m.eventType ?? m.notificationType ?? '');
  const mail = (m.mail ?? {}) as { messageId?: string; headers?: { name: string; value: string }[]; timestamp?: string };
  const sendId = mail.headers?.find(h => h.name?.toLowerCase() === 'x-crm-send')?.value ?? null;
  const ev: SesEvent = { kind: 'other', messageId: mail.messageId ?? null, sendId, suppress: [], at: new Date().toISOString() };

  switch (type) {
    case 'Delivery': ev.kind = 'delivered'; break;
    case 'Open': ev.kind = 'opened'; break;
    case 'Click': ev.kind = 'clicked'; break;
    case 'Bounce': {
      const b = (m.bounce ?? {}) as { bounceType?: string; bounceSubType?: string; bouncedRecipients?: { emailAddress: string; diagnosticCode?: string }[] };
      // רק חזרה קבועה (כתובת לא קיימת) — חזרה זמנית (תיבה מלאה) לא מוסיפה להסרה
      if (b.bounceType !== 'Permanent') return { ...ev, kind: 'other' };
      ev.kind = 'bounced';
      ev.suppress = (b.bouncedRecipients ?? []).map(r => ({
        email: String(r.emailAddress ?? '').toLowerCase(),
        reason: 'bounced' as const,
        detail: `${b.bounceSubType ?? ''} ${r.diagnosticCode ?? ''}`.trim().slice(0, 300),
      })).filter(s => s.email);
      break;
    }
    case 'Complaint': {
      const c = (m.complaint ?? {}) as { complainedRecipients?: { emailAddress: string }[]; complaintFeedbackType?: string };
      ev.kind = 'complained';
      ev.suppress = (c.complainedRecipients ?? []).map(r => ({
        email: String(r.emailAddress ?? '').toLowerCase(),
        reason: 'complained' as const,
        detail: String(c.complaintFeedbackType ?? 'סימן כספאם'),
      })).filter(s => s.email);
      break;
    }
    default: ev.kind = 'other';
  }
  return ev;
}
