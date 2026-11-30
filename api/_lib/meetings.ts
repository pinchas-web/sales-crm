/**
 * פגישות — לוגיקה טהורה, משותפת לשרת (תזכורות במייל) ולמסך.
 * בלי תלות ב-Node או בדפדפן.
 *
 * שעות הפגישה נשמרות כמו שפנחס מקליד אותן: תאריך + שעה בשעון ישראל.
 * ההמרה ל-UTC (ליומן גוגל ול-.ics) נעשית כאן, לפי אזור הזמן Asia/Jerusalem,
 * כך שהיא נכונה גם בשעון קיץ וגם כשהמחשב או השרת מכוונים לאזור זמן אחר.
 */

export type MeetingStatus = 'scheduled' | 'held' | 'postponed' | 'cancelled';
export type PaymentStatus = 'paid' | 'waiting' | 'cancelled';

export interface Meeting {
  id: string;
  /** איש הקשר — ליד קיים ב-CRM */
  leadId: string;
  /** החבילה (רכישה ב"קליטה") שהפגישה יורדת ממנה, אם יש */
  clientId?: string;
  /** סוג הפגישה — מוצר מקטלוג המוצרים */
  productId?: string;
  /** YYYY-MM-DD, שעון ישראל */
  date: string;
  /** HH:MM, שעון ישראל */
  time: string;
  durationMin: number;
  place?: string;
  link?: string;
  status: MeetingStatus;
  summary?: string;
  homework?: string;
  /** תשלום לפגישה בודדת (כשהפגישה בתוך חבילה — התשלום נשמר על החבילה) */
  paymentStatus?: PaymentStatus | '';
  assignedTo: string;
  followUpTaskId?: string;
  waReminderSentAt?: string;
  emailReminderSentAt?: string;
  createdAt: string;
  updatedAt: string;
}

export const MEETING_STATUS_LABELS: Record<MeetingStatus, string> = {
  scheduled: 'נקבעה',
  held:      'התקיימה',
  postponed: 'נדחתה',
  cancelled: 'בוטלה',
};

export const PAYMENT_LABELS: Record<PaymentStatus, string> = {
  paid:      'שולם',
  waiting:   'ממתין לתשלום',
  cancelled: 'בוטל',
};

export const DURATIONS = [30, 45, 60, 90, 120];

/** המפתח ב-labels שבו נשמר נוסח התזכורת בוואטסאפ (בלי טבלה חדשה) */
export const WA_TEMPLATE_KEY = 'meetings.waTemplate';

export const DEFAULT_WA_TEMPLATE =
  'שלום {שם}, תזכורת קטנה לפגישה שלנו {יום} בשעה {שעה}.\n' +
  'איפה: {מקום}\n' +
  'הקישור לזום: {קישור}\n' +
  'אם משהו השתנה, אפשר לעדכן אותי כאן.\n' +
  'מחכה לך, פנחס';

// ─── זמנים ────────────────────────────────────────────────────────────────────

const TZ = 'Asia/Jerusalem';
const pad = (n: number) => String(n).padStart(2, '0');

/** כמה דקות ישראל מקדימה את UTC ברגע הזה (120 בחורף, 180 בקיץ) */
function israelOffsetMin(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/** תאריך + שעה בשעון ישראל → הרגע המדויק (Date ב-UTC) */
export function israelToUtc(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let utc = guess - israelOffsetMin(new Date(guess)) * 60000;
  // סביב מעבר שעון — מתקנים לפי ההיסט ברגע שיצא
  utc = guess - israelOffsetMin(new Date(utc)) * 60000;
  return new Date(utc);
}

/** התאריך של היום בישראל (YYYY-MM-DD) — גם כשהשרת רץ ב-UTC */
export function israelToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const HEB_DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

/** "היום" / "מחר" / "ביום שלישי 2.12" */
export function dayLabel(date: string, today: string): string {
  if (date === today) return 'היום';
  if (date === addDays(today, 1)) return 'מחר';
  if (date === addDays(today, -1)) return 'אתמול';
  const [y, m, d] = date.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `ביום ${HEB_DAYS[wd]} ${d}.${m}`;
}

export function shortDate(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${d}.${m}`;
}

// ─── יומן גוגל ו-ics ──────────────────────────────────────────────────────────

/** 20261201T080000Z */
export const calStamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export interface CalEvent {
  uid: string;
  start: Date;
  end: Date;
  title: string;
  details: string;
  location: string;
}

export function meetingEvent(m: Meeting, contactName: string, typeName?: string): CalEvent {
  const start = israelToUtc(m.date, m.time);
  const end = new Date(start.getTime() + (m.durationMin || 60) * 60000);
  const title = [typeName || 'פגישה', contactName].filter(Boolean).join(' · ');
  const details = [
    contactName && `עם: ${contactName}`,
    m.link && `קישור: ${m.link}`,
    m.homework && `משימה לבית: ${m.homework}`,
  ].filter(Boolean).join('\n');
  return { uid: `${m.id}@sales-crm`, start, end, title, details, location: m.link || m.place || '' };
}

/** קישור "הוספה ליומן גוגל" בלחיצה אחת — בלי חיבור ובלי הרשאות */
export function googleCalendarUrl(e: CalEvent): string {
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: e.title,
    dates: `${calStamp(e.start)}/${calStamp(e.end)}`,
    details: e.details,
    location: e.location,
    ctz: TZ,
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

/** קובץ יומן (.ics) — נפתח בגוגל, באאוטלוק ובאייפון */
export function buildIcs(events: CalEvent[], now: Date = new Date()): string {
  const txt = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
  const stamp = calStamp(now);
  const body = events.map(e => [
    'BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`,
    `DTSTART:${calStamp(e.start)}`, `DTEND:${calStamp(e.end)}`,
    `SUMMARY:${txt(e.title)}`, `DESCRIPTION:${txt(e.details)}`, `LOCATION:${txt(e.location)}`,
    'END:VEVENT',
  ].join('\r\n'));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//sales-crm//meetings//he', 'CALSCALE:GREGORIAN', ...body, 'END:VCALENDAR'].join('\r\n');
}

// ─── תזכורות ──────────────────────────────────────────────────────────────────

export interface ReminderVars {
  'שם': string;
  'יום': string;
  'שעה': string;
  'מקום': string;
  'קישור': string;
  'נושא': string;
}

export function reminderVars(m: Meeting, contactName: string, typeName: string, today: string): ReminderVars {
  return {
    'שם': (contactName || '').trim().split(/\s+/)[0] ?? '',
    'יום': dayLabel(m.date, today),
    'שעה': m.time,
    'מקום': m.place ?? '',
    'קישור': m.link ?? '',
    'נושא': typeName ?? '',
  };
}

/** ממלא את הנוסח. שורה שיש בה שדה ריק (למשל אין קישור לזום) — יורדת כולה. */
export function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.split('\n')
    .filter(line => [...line.matchAll(/\{(\S+?)\}/g)].every(x => (vars[x[1]] ?? '') !== ''))
    .join('\n')
    .replace(/\{(\S+?)\}/g, (all, k: string) => vars[k] ?? all)
    .trim();
}

/** 050-1234567 → 972501234567 */
export function intlPhone(phone: string): string {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('972')) return d;
  if (d.startsWith('0')) d = d.slice(1);
  return d ? '972' + d : '';
}

/** קישור וואטסאפ חינמי (wa.me) עם ההודעה מוכנה — לוחצים ושולחים */
export function waLink(phone: string, text: string): string {
  const p = intlPhone(phone);
  return p ? `https://wa.me/${p}?text=${encodeURIComponent(text)}` : '';
}

/** הפגישות שצריך להזכיר עליהן: נקבעו לתאריך הזה ועוד לא בוטלו או נדחו */
export function meetingsOn(meetings: Meeting[], date: string): Meeting[] {
  return meetings
    .filter(m => m.date === date && m.status === 'scheduled')
    .sort((a, b) => a.time.localeCompare(b.time));
}

// ─── חיפוש איש קשר ────────────────────────────────────────────────────────────

const onlyDigits = (s: string) => s.replace(/\D/g, '');

/** חיפוש לפי שם או טלפון (גם בלי מקפים, ועם/בלי 972 או 0 בהתחלה) */
export function matchLeads<T extends { name: string; phone: string }>(leads: T[], query: string, limit = 8): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return leads.slice(0, limit);
  const qd = onlyDigits(q).replace(/^972/, '').replace(/^0/, '');
  return leads.filter(l =>
    l.name.toLowerCase().includes(q) || (qd.length >= 2 && onlyDigits(l.phone).includes(qd)),
  ).slice(0, limit);
}

// ─── חבילות ───────────────────────────────────────────────────────────────────

export interface PackageLike { id: string; leadId: string; productId: string; closedAt: string }

/** החבילה הפעילה של איש קשר למוצר מסוים (אם קנה כמה פעמים — האחרונה) */
export function findPackage<T extends PackageLike>(clients: T[], leadId: string, productId?: string): T | undefined {
  if (!productId) return undefined;
  return clients
    .filter(c => c.leadId === leadId && c.productId === productId)
    .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''))[0];
}

export interface PackageUsage {
  /** כמה פגישות יש בחבילה (undefined = המוצר לא מוגדר כחבילת פגישות) */
  total?: number;
  used: number;
  remaining?: number;
}

/** כל פגישה שסומנה "התקיימה" יורדת מהחבילה */
export function packageUsage(clientId: string, sessionCount: number | undefined, meetings: Meeting[]): PackageUsage {
  const used = meetings.filter(m => m.clientId === clientId && m.status === 'held').length;
  const total = sessionCount && sessionCount > 0 ? sessionCount : undefined;
  return { total, used, remaining: total === undefined ? undefined : total - used };
}
