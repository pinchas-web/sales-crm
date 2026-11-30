/**
 * פגישות — זמנים (ישראל ↔ UTC), יומן גוגל, וואטסאפ, חבילות, הרשאות בשרת, ותזכורות במייל.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDb, fakeRes } from './fakeSupabase';

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb, user: null as null | { crm_user_id: string; role: string; email: string } }));

vi.mock('../api/_lib/supabaseAdmin', async () => {
  const { FakeDb } = await import('./fakeSupabase');
  h.db = new FakeDb();
  return { supabaseAdmin: h.db };
});
vi.mock('../api/_lib/auth', () => ({ validateRequest: async (a?: string) => (a ? h.user : null) }));

import stateHandler from '../api/state';
import { sendTomorrowReminders, type ReminderMailer } from '../api/_lib/meetingReminders';
import {
  addDays, buildIcs, dayLabel, fillTemplate, findPackage, googleCalendarUrl, israelToday, israelToUtc,
  matchLeads, meetingEvent, meetingsOn, packageUsage, reminderVars, waLink, DEFAULT_WA_TEMPLATE, type Meeting,
} from '../api/_lib/meetings';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const mt = (p: Partial<Meeting>): Meeting => ({
  id: 'x', leadId: 'l1', date: '2026-12-01', time: '10:00', durationMin: 60, status: 'scheduled',
  assignedTo: 'u1', createdAt: '', updatedAt: '', ...p,
});

// ─────────────────────────────────────────────────────────────────────────────
describe('שעון ישראל', () => {
  it('חורף: 10:00 בישראל = 08:00 UTC', () => {
    expect(israelToUtc('2026-12-01', '10:00').toISOString()).toBe('2026-12-01T08:00:00.000Z');
  });
  it('קיץ: 10:00 בישראל = 07:00 UTC', () => {
    expect(israelToUtc('2026-07-01', '10:00').toISOString()).toBe('2026-07-01T07:00:00.000Z');
  });
  it('יום המעבר לשעון קיץ (27.3.2026) — אחרי המעבר כבר UTC+3', () => {
    expect(israelToUtc('2026-03-27', '12:00').toISOString()).toBe('2026-03-27T09:00:00.000Z');
    expect(israelToUtc('2026-03-26', '12:00').toISOString()).toBe('2026-03-26T10:00:00.000Z');
  });
  it('"היום" לפי ישראל, גם כשבשרת (UTC) עוד אתמול', () => {
    expect(israelToday(new Date('2026-11-30T22:30:00Z'))).toBe('2026-12-01');
    expect(israelToday(new Date('2026-11-30T21:30:00Z'))).toBe('2026-11-30');
  });
  it('חישוב ימים, כולל סוף חודש ושנה', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('תוויות יום בעברית', () => {
    expect(dayLabel('2026-12-01', '2026-12-01')).toBe('היום');
    expect(dayLabel('2026-12-02', '2026-12-01')).toBe('מחר');
    expect(dayLabel('2026-12-04', '2026-12-01')).toBe('ביום שישי 4.12');
  });
});

describe('יומן גוגל ו-ics', () => {
  it('קישור הוספה ליומן עם השעה הנכונה ב-UTC', () => {
    const url = googleCalendarUrl(meetingEvent(mt({ durationMin: 90, link: 'https://zoom.us/j/1' }), 'רחל כהן', 'פגישת ייעוץ'));
    const q = new URL(url).searchParams;
    expect(url.startsWith('https://calendar.google.com/calendar/render?')).toBe(true);
    expect(q.get('action')).toBe('TEMPLATE');
    expect(q.get('dates')).toBe('20261201T080000Z/20261201T093000Z');
    expect(q.get('text')).toBe('פגישת ייעוץ · רחל כהן');
    expect(q.get('location')).toBe('https://zoom.us/j/1');
  });
  it('קובץ ics תקין, עם תווים מיוחדים מוגנים', () => {
    const ics = buildIcs([meetingEvent(mt({ place: 'רחוב א, בני ברק; קומה 2' }), 'רחל', '')], new Date('2026-11-30T00:00:00Z'));
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('DTSTART:20261201T080000Z');
    expect(ics).toContain('LOCATION:רחוב א\\, בני ברק\\; קומה 2');
    expect(ics.split('\r\n').filter(l => l === 'BEGIN:VEVENT')).toHaveLength(1);
  });
});

describe('תזכורת בוואטסאפ', () => {
  it('ממלא את הנוסח ומוריד שורות של פרטים חסרים', () => {
    const text = fillTemplate(DEFAULT_WA_TEMPLATE, reminderVars(mt({ place: 'הקליניקה' }), 'רחל כהן', '', '2026-11-30') as Any);
    expect(text).toContain('שלום רחל, תזכורת קטנה לפגישה שלנו מחר בשעה 10:00.');
    expect(text).toContain('איפה: הקליניקה');
    expect(text).not.toContain('זום');
    expect(text).not.toContain('{');
  });
  it('קישור wa.me חינמי עם מספר בינלאומי', () => {
    expect(waLink('050-123 4567', 'היי')).toBe('https://wa.me/972501234567?text=%D7%94%D7%99%D7%99');
    expect(waLink('+972501234567', 'x')).toBe('https://wa.me/972501234567?text=x');
    expect(waLink('', 'x')).toBe('');
  });
  it('רשימת "מחר" — רק פגישות שנקבעו, לפי השעה', () => {
    const list = meetingsOn([
      mt({ id: 'a', time: '12:00' }), mt({ id: 'b', time: '09:00' }),
      mt({ id: 'c', status: 'cancelled' }), mt({ id: 'd', date: '2026-12-02' }),
    ], '2026-12-01');
    expect(list.map(m => m.id)).toEqual(['b', 'a']);
  });
});

describe('חבילות', () => {
  it('רק פגישה שהתקיימה יורדת מהחבילה', () => {
    const ms = [
      mt({ id: '1', clientId: 'c1', status: 'held' }), mt({ id: '2', clientId: 'c1', status: 'held' }),
      mt({ id: '3', clientId: 'c1', status: 'cancelled' }), mt({ id: '4', clientId: 'c1' }),
      mt({ id: '5', clientId: 'c2', status: 'held' }),
    ];
    expect(packageUsage('c1', 10, ms)).toEqual({ total: 10, used: 2, remaining: 8 });
    expect(packageUsage('c1', undefined, ms)).toEqual({ total: undefined, used: 2, remaining: undefined });
  });
  it('בוחר את הרכישה האחרונה של אותו מוצר', () => {
    const cl = [
      { id: 'old', leadId: 'l1', productId: 'p1', closedAt: '2026-01-01' },
      { id: 'new', leadId: 'l1', productId: 'p1', closedAt: '2026-06-01' },
      { id: 'other', leadId: 'l1', productId: 'p2', closedAt: '2026-09-01' },
    ];
    expect(findPackage(cl, 'l1', 'p1')?.id).toBe('new');
    expect(findPackage(cl, 'l1', undefined)).toBeUndefined();
  });
});

describe('חיפוש איש קשר', () => {
  const leads = [
    { id: 'l1', name: 'רחל כהן', phone: '050-1111111' },
    { id: 'l2', name: 'משה לוי', phone: '052-2222222' },
  ] as Any;
  it('לפי שם', () => expect(matchLeads(leads, 'כהן').map((l: Any) => l.id)).toEqual(['l1']));
  it('לפי טלפון, גם בלי מקפים ועם 972', () => {
    expect(matchLeads(leads, '0522222').map((l: Any) => l.id)).toEqual(['l2']);
    expect(matchLeads(leads, '972501111').map((l: Any) => l.id)).toEqual(['l1']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
const CONFIG_ID = '00000000-0000-0000-0000-000000000001';

function seed() {
  h.db.reset({
    crm_config: [{
      id: CONFIG_ID,
      users: [{ id: 'u1', name: 'פנחס', role: 'admin' }, { id: 'u2', name: 'יוסי', role: 'salesperson' }],
      statuses: [], products: [{ id: 'p1', name: 'ליווי אישי', price: 3000, sessionCount: 10 }],
      dropdown_options: {}, custom_fields: [], labels: {}, nav_config: [], sales_targets: {},
      automation_rules: [], table_column_prefs: {}, daily_summary_email: '',
    }],
    leads: [
      { id: 'l1', name: 'רחל כהן', phone: '050-1', email: 'rachel@x.com', assigned_to: 'u2' },
      { id: 'l2', name: 'משה לוי', phone: '050-2', email: '', assigned_to: 'u3' },
      { id: 'l3', name: 'דוד', phone: '050-3', email: 'david@x.com', assigned_to: 'u3' },
    ],
    activities: [], tasks: [], chat_messages: [], pinned_notes: [],
    clients: [{ id: 'c1', lead_id: 'l1', product_id: 'p1', deal_value: 3000, assigned_to: 'u1', payment_status: 'waiting' }],
    meetings: [
      { id: 'm1', lead_id: 'l1', client_id: 'c1', product_id: 'p1', date: '2026-12-01', time: '10:00', status: 'scheduled', payment_status: null },
      { id: 'm2', lead_id: 'l2', date: '2026-12-01', time: '11:00', status: 'scheduled', payment_status: 'waiting' },
      { id: 'm3', lead_id: 'l3', date: '2026-12-01', time: '12:00', status: 'cancelled' },
      { id: 'm4', lead_id: 'l3', date: '2026-12-02', time: '12:00', status: 'scheduled' },
    ],
  });
}
beforeEach(seed);

const as = (role: string, uid: string) => { h.user = { crm_user_id: uid, role, email: `${uid}@x.com` }; };
async function call(req: Any) {
  const res = fakeRes();
  await stateHandler({ headers: { authorization: 'Bearer t' }, ...req } as Any, res as Any);
  return { status: res.statusCode, body: res.body as Any };
}
const get = () => call({ method: 'GET' });
const patch = (changes: Any) => call({ method: 'POST', body: { patch: true, changes, config: {} } });
const row = (t: string, id: string) => h.db.rows(t).find(r => r.id === id) as Any;

describe('פגישות בשרת — הרשאות', () => {
  it('מנהל רואה את כל הפגישות, כולל מצב תשלום', async () => {
    as('admin', 'u1');
    const { body } = await get();
    expect(body.meetings.map((m: Any) => m.id).sort()).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(body.meetings.find((m: Any) => m.id === 'm2').paymentStatus).toBe('waiting');
    expect(body.clients[0].paymentStatus).toBe('waiting');
  });
  it('נציג רואה רק פגישות של הלידים שלו, ובלי תשלומים', async () => {
    as('salesperson', 'u2');
    const { body } = await get();
    expect(body.meetings.map((m: Any) => m.id)).toEqual(['m1']);
    expect('paymentStatus' in body.meetings[0]).toBe(false);
    expect('paymentStatus' in body.clients[0]).toBe(false);
  });
  it('נציג יכול לקבוע פגישה עם ליד שלו, אבל לא עם ליד של אחר', async () => {
    as('salesperson', 'u2');
    const r = await patch({ meetings: { upsert: [
      { id: 'n1', leadId: 'l1', date: '2026-12-05', time: '09:00', status: 'scheduled' },
      { id: 'n2', leadId: 'l2', date: '2026-12-05', time: '09:00', status: 'scheduled' },
    ], update: [], delete: [] } });
    expect(r.body.refused).toBe(1);
    expect(row('meetings', 'n1')).toBeDefined();
    expect(row('meetings', 'n2')).toBeUndefined();
  });
  it('נציג לא יכול לשנות מצב תשלום, גם בבקשה שנבנתה ידנית', async () => {
    as('salesperson', 'u2');
    await patch({
      meetings: { upsert: [], update: [{ id: 'm1', paymentStatus: 'paid' }], delete: [] },
      clients: { upsert: [], update: [{ id: 'c1', paymentStatus: 'paid' }], delete: [] },
    });
    expect(row('meetings', 'm1').payment_status).toBeNull();
    expect(row('clients', 'c1').payment_status).toBe('waiting');
  });
  it('נציג מסמן "התקיימה" — ומצב התשלום הקיים לא נמחק', async () => {
    as('salesperson', 'u2');
    h.db.rows('meetings')[0].payment_status = 'paid';
    await patch({ meetings: { upsert: [], update: [{ id: 'm1', status: 'held', summary: 'טוב' }], delete: [] } });
    expect(row('meetings', 'm1')).toMatchObject({ status: 'held', summary: 'טוב', payment_status: 'paid' });
  });
  it('מזכירות מעדכנת תשלום של פגישה ושל חבילה', async () => {
    as('secretary', 'u4');
    await patch({
      meetings: { upsert: [], update: [{ id: 'm2', paymentStatus: 'paid' }], delete: [] },
      clients: { upsert: [], update: [{ id: 'c1', paymentStatus: 'paid' }], delete: [] },
    });
    expect(row('meetings', 'm2').payment_status).toBe('paid');
    expect(row('clients', 'c1').payment_status).toBe('paid');
  });
  it('שמירת לקוח בלי מצב תשלום לא שולחת את העמודה (עובד גם לפני ההגירה)', async () => {
    as('admin', 'u1');
    await patch({ clients: { upsert: [{ id: 'c9', leadId: 'l1', productId: 'p1', closedAt: '2026-01-01' }], update: [], delete: [] } });
    expect('payment_status' in row('clients', 'c9')).toBe(false);
  });
  it('נציג לא יכול למחוק פגישה של ליד שאינו שלו', async () => {
    as('salesperson', 'u2');
    await patch({ meetings: { upsert: [], update: [], delete: ['m2', 'm1'] } });
    expect(row('meetings', 'm2')).toBeDefined();
    expect(row('meetings', 'm1')).toBeUndefined();
  });
  it('בלי טבלת פגישות (לפני ההגירה) — שאר ה-CRM נטען כרגיל', async () => {
    as('admin', 'u1');
    const orig = h.db.from.bind(h.db);
    h.db.from = ((t: string) => t === 'meetings'
      ? { select: () => ({ then: (ok: Any) => Promise.resolve({ data: null, error: { message: 'relation "meetings" does not exist' } }).then(ok) }) }
      : orig(t)) as Any;
    try {
      const { status, body } = await get();
      expect(status).toBe(200);
      expect(body.meetings).toEqual([]);
      expect(body.leads).toHaveLength(3);
    } finally { h.db.from = orig; }
  });
});

describe('תזכורות במייל יום לפני', () => {
  const NOW = new Date('2026-11-30T15:00:00Z'); // 17:00 בישראל
  const fakeMailer = (configured = true) => {
    const sent: { to: string; subject: string; html: string }[] = [];
    const m: ReminderMailer = { configured: () => configured, send: async (to, subject, html) => { sent.push({ to, subject, html }); return 'sent'; } };
    return { m, sent };
  };

  it('שולח רק לפגישות של מחר שנקבעו ויש להן מייל, ומסמן שנשלח', async () => {
    const { m, sent } = fakeMailer();
    const r = await sendTomorrowReminders({ now: NOW, mailer: m });
    expect(r).toMatchObject({ date: '2026-12-01', sent: 1, noEmail: 1, failed: 0 });
    expect(sent[0].to).toBe('rachel@x.com');
    expect(sent[0].subject).toBe('תזכורת: פגישה מחר בשעה 10:00');
    expect(sent[0].html).toContain('dir="rtl"');
    expect(sent[0].html).toContain('שלום רחל');
    expect(row('meetings', 'm1').email_reminder_sent_at).toBe(NOW.toISOString());
  });
  it('לא שולח פעמיים', async () => {
    const { m, sent } = fakeMailer();
    await sendTomorrowReminders({ now: NOW, mailer: m });
    await sendTomorrowReminders({ now: NOW, mailer: m });
    expect(sent).toHaveLength(1);
  });
  it('משתמש בנוסח ששמרו במסך', async () => {
    h.db.rows('crm_config')[0].labels = { 'meetings.waTemplate': 'היי {שם}, נתראה {יום} ב-{שעה}' };
    const { m, sent } = fakeMailer();
    await sendTomorrowReminders({ now: NOW, mailer: m });
    expect(sent[0].html).toContain('היי רחל, נתראה מחר ב-10:00');
  });
  it('בלי הגדרות מייל — לא נוגע בכלום ומחזיר "לא מחובר"', async () => {
    const { m, sent } = fakeMailer(false);
    const r = await sendTomorrowReminders({ now: NOW, mailer: m });
    expect(r.notConfigured).toBe(true);
    expect(sent).toHaveLength(0);
    expect(row('meetings', 'm1').email_reminder_sent_at).toBeUndefined();
  });

  describe('מי יכול להפעיל', () => {
    const route = (headers: Any) => call({ method: 'POST', url: '/api/state?route=meeting-reminders', headers });
    beforeEach(() => { delete process.env.CRON_SECRET; delete process.env.SMTP_USER; delete process.env.SMTP_PASS; });

    it('אורח בלי הרשאה — 401', async () => {
      h.user = null;
      expect((await route({})).status).toBe(401);
    });
    it('ה-Cron של Vercel — מורשה', async () => {
      const r = await route({ 'user-agent': 'vercel-cron/1.0' });
      expect(r.status).toBe(200);
      expect(r.body.notConfigured).toBe(true);
    });
    it('עם CRON_SECRET — רק עם הסוד הנכון', async () => {
      process.env.CRON_SECRET = 's3cret';
      h.user = null;
      expect((await route({ 'user-agent': 'vercel-cron/1.0' })).status).toBe(401);
      expect((await route({ authorization: 'Bearer s3cret' })).status).toBe(200);
    });
    it('מנהל ומזכירות מורשים בלחיצה; נציג לא', async () => {
      as('admin', 'u1');
      expect((await route({ authorization: 'Bearer t' })).status).toBe(200);
      as('secretary', 'u4');
      expect((await route({ authorization: 'Bearer t' })).status).toBe(200);
      as('salesperson', 'u2');
      expect((await route({ authorization: 'Bearer t' })).status).toBe(401);
    });
  });
});
