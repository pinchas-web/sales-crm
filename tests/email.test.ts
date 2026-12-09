/**
 * דיוור במייל — בדיקות של התבנית, קהל היעד, הרשאות, שליחה במנות, הסרה ואירועים מ-Amazon.
 * מריצות את קוד השרת האמיתי מול מסד מדומה; nodemailer מדומה (לא יוצא אף מייל).
 */
import { generateKeyPairSync, createSign } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDb, fakeRes } from './fakeSupabase';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  user: null as null | { crm_user_id: string; role: string; email: string },
  mails: [] as Array<{ to: string; subject: string; html: string; text: string; headers: Record<string, string> }>,
  failNext: '' as string,
}));

vi.mock('../api/_lib/supabaseAdmin', async () => {
  const { FakeDb } = await import('./fakeSupabase');
  h.db = new FakeDb();
  return { supabaseAdmin: h.db };
});
vi.mock('../api/_lib/auth', () => ({ validateRequest: async () => h.user }));
vi.mock('nodemailer', () => ({
  createTransport: () => ({
    sendMail: async (m: { to: string; subject: string; html: string; text: string; headers: Record<string, string> }) => {
      if (h.failNext) { const e = h.failNext; h.failNext = ''; throw new Error(e); }
      h.mails.push(m);
      return { response: `250 Ok 0107msg-${h.mails.length}-000000` };
    },
  }),
}));

process.env.SES_SMTP_HOST = 'email-smtp.eu-central-1.amazonaws.com';
process.env.SES_SMTP_USER = 'AKIA';
process.env.SES_SMTP_PASS = 'secret';
process.env.MARKETING_FROM_EMAIL = 'news@example.co.il';
process.env.MARKETING_SENDER_CONTACT = 'רחוב הדוגמה 1, ירושלים';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.APP_URL = 'https://crm.example.com';

import handler from '../api/marketing-generate';
import {
  renderBody, renderEmail, legalSubject, resolveAudience, parseImport, EMPTY_AUDIENCE,
} from '../api/_lib/emailTemplate';
import { unsubscribeToken, verifyUnsubscribeToken, webhookKey, parseSesMessageId, snsStringToSign } from '../api/_lib/emailSes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const ADMIN = { crm_user_id: 'u1', role: 'admin', email: 'p@x.com' };
const OFFICE = { crm_user_id: 'u5', role: 'office_manager', email: 'o@x.com' };
const SALES = { crm_user_id: 'u2', role: 'salesperson', email: 's@x.com' };

function seed() {
  h.db.reset({
    leads: [
      { id: 'l1', name: 'דנה כהן', email: 'Dana@X.com', status: 'won', interested_in: ['p1'] },
      { id: 'l2', name: 'יוסי לוי', email: 'yossi@x.com', status: 'won', interested_in: [] },
      { id: 'l3', name: 'רותי', email: 'ruti@x.com', status: 'new', interested_in: ['p1'] },
      { id: 'l4', name: 'בלי מייל', email: '', status: 'new', interested_in: [] },
      { id: 'l5', name: 'שבור', email: 'not-an-email', status: 'new', interested_in: [] },
    ],
    clients: [
      { id: 'c1', lead_id: 'l1', product_id: 'p1' },
      { id: 'c2', lead_id: 'l2', product_id: 'p2' },
    ],
    activities: [],
    email_campaigns: [], email_sends: [], email_subscribers: [], email_suppressions: [],
  });
  h.mails.length = 0;
  h.failNext = '';
}

async function call(method: string, opts: { query?: string; body?: Any; headers?: Record<string, string> } = {}) {
  const res = fakeRes();
  const url = `/api/marketing-generate?route=email${opts.query ?? ''}`;
  const query = Object.fromEntries(new URL(url, 'http://x').searchParams);
  await handler({ method, url, query, headers: opts.headers ?? {}, body: opts.body } as Any, res as Any);
  return res as Any;
}

async function newCampaign(audience: Any = { ...EMPTY_AUDIENCE }) {
  const r = await call('POST', { body: { action: 'save', campaign: { name: 'בדיקה', subject: 'מבצע חנוכה', preheader: 'רק השבוע', body: 'היי {{שם}},\n\nיש לנו **חדשות**.\n\n[[לפרטים | https://example.com/a?x=1&y=2]]', audience } } });
  expect(r.statusCode).toBe(200);
  return r.body.campaign;
}

beforeEach(() => { seed(); h.user = ADMIN; });

describe('תבנית', () => {
  it('מוסיפה "פרסומת" לנושא, פעם אחת', () => {
    expect(legalSubject('מבצע')).toBe('פרסומת: מבצע');
    expect(legalSubject('פרסומת: מבצע')).toBe('פרסומת: מבצע');
  });

  it('מנטרלת HTML, מאפשרת רק קישורי http/mailto, ובונה כפתור', () => {
    const html = renderBody('<script>x</script> [רע](javascript:alert(1)) [טוב](https://a.com)\n\n[[לחצו | https://b.com/?a=1&b=2]]');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript');
    expect(html).toContain('href="https://a.com"');
    expect(html).toContain('href="https://b.com/?a=1&amp;b=2"');
    expect(html).toContain('>לחצו</a>');
  });

  it('שם פרטי, ובלי שם — בלי רווח מיותר לפני פסיק', () => {
    expect(renderBody('היי {{שם}}, מה נשמע', 'דנה')).toContain('היי דנה, מה נשמע');
    expect(renderBody('היי {{שם}}, מה נשמע', '')).toContain('היי, מה נשמע');
  });

  it('המייל המלא: מימין לשמאל, קישור הסרה ופרטי שולח', () => {
    const html = renderEmail({ subject: 's', preheader: 'p', body: 'b', name: 'דנה כהן', unsubscribeUrl: 'https://u', footer: { senderName: 'פנחס', senderContact: 'כתובת' } });
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('href="https://u"');
    expect(html).toContain('פנחס · כתובת');
  });
});

describe('קהל יעד', () => {
  const data = () => ({
    leads: h.db.rows('leads') as Any, clients: h.db.rows('clients') as Any,
    subscribers: [{ email: 'sub@x.com', name: 'מנוי' }, { email: 'dana@x.com', name: 'כפול' }],
    suppressed: new Set(['yossi@x.com']),
  });

  it('לקוחות בלבד, בלי מי שהוסר, מייל באותיות קטנות', () => {
    const r = resolveAudience({ ...EMPTY_AUDIENCE, clients: true }, data());
    expect(r.recipients.map(x => x.email)).toEqual(['dana@x.com']);
    expect(r.suppressedCount).toBe(1);
  });

  it('סינון לפי מוצר שנקנה', () => {
    const r = resolveAudience({ ...EMPTY_AUDIENCE, clients: true, productIds: ['p2'] }, { ...data(), suppressed: new Set() });
    expect(r.recipients.map(x => x.email)).toEqual(['yossi@x.com']);
  });

  it('לידים (לא לקוחות) לפי סטטוס, ומנויים בלי כפילויות', () => {
    const r = resolveAudience({ ...EMPTY_AUDIENCE, clients: true, leads: true, subscribers: true, leadStatuses: ['new'] }, data());
    expect(r.recipients.map(x => x.email).sort()).toEqual(['dana@x.com', 'ruti@x.com', 'sub@x.com']);
    expect(r.invalidCount).toBe(1);
  });

  it('ייבוא: מייל ושם בכל סדר, מדלג על כותרת, מדווח שורות שבורות', () => {
    const r = parseImport('email,name\nA@x.com,אבי\nבני,b@x.com\nשורה בלי מייל\na@x.com,כפול');
    expect(r.rows).toEqual([{ email: 'a@x.com', name: 'אבי' }, { email: 'b@x.com', name: 'בני' }]);
    expect(r.bad).toEqual(['שורה בלי מייל']);
  });
});

describe('קישור הסרה', () => {
  it('חתום: שינוי של המייל נפסל', () => {
    const t = unsubscribeToken('dana@x.com', '11111111-1111-1111-1111-111111111111');
    expect(verifyUnsubscribeToken(t)).toEqual({ email: 'dana@x.com', sendId: '11111111-1111-1111-1111-111111111111' });
    const forged = `${Buffer.from('other@x.com').toString('base64url')}.${t.split('.').slice(1).join('.')}`;
    expect(verifyUnsubscribeToken(forged)).toBeNull();
  });

  it('מזהה ההודעה של Amazon מתוך תשובת ה-SMTP', () => {
    expect(parseSesMessageId('250 Ok 0107018c-abc-000000')).toBe('0107018c-abc-000000');
    expect(parseSesMessageId(undefined)).toBeNull();
  });
});

describe('הרשאות', () => {
  it('נציג מכירות לא נכנס בכלל', async () => {
    h.user = SALES;
    expect((await call('GET', { query: '&list=1' })).statusCode).toBe(403);
  });

  it('ניהול משרד כותב טיוטה ורואה קהל, אבל לא שולח ולא מייבא', async () => {
    h.user = OFFICE;
    const c = await newCampaign();
    expect((await call('POST', { body: { action: 'audience', audience: { clients: true } } })).body.count).toBe(2);
    expect((await call('POST', { body: { action: 'start', id: c.id, expectedCount: 2 } })).statusCode).toBe(403);
    expect((await call('POST', { body: { action: 'import', text: 'a@x.com', consent: 'x' } })).statusCode).toBe(403);
    const cfg = (await call('GET', { query: '&config=1' })).body;
    expect(cfg.canSend).toBe(false);
    expect(cfg.webhookUrl).toBeUndefined();
  });

  it('בלי התחברות — 401', async () => {
    h.user = null;
    expect((await call('GET', { query: '&list=1' })).statusCode).toBe(401);
  });
});

describe('שליחה', () => {
  it('מתחילים, שולחים במנות, וכל מייל יוצא עם נושא חוקי וקישור הסרה אישי', async () => {
    const c = await newCampaign({ ...EMPTY_AUDIENCE, clients: true });

    const wrong = await call('POST', { body: { action: 'start', id: c.id, expectedCount: 5 } });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.body.count).toBe(2);

    const start = await call('POST', { body: { action: 'start', id: c.id, expectedCount: 2 } });
    expect(start.statusCode).toBe(200);
    // לחיצה שנייה לא יוצרת תור כפול
    expect((await call('POST', { body: { action: 'start', id: c.id, expectedCount: 2 } })).statusCode).toBe(409);
    expect(h.db.rows('email_sends')).toHaveLength(2);

    // אסור לערוך אחרי שיצא
    expect((await call('POST', { body: { action: 'save', campaign: { ...c, subject: 'אחר' } } })).statusCode).toBe(409);

    const batch = await call('POST', { body: { action: 'batch', id: c.id } });
    expect(batch.body.sent).toBe(2);
    expect(batch.body.status).toBe('sent');
    expect(h.mails).toHaveLength(2);

    const m = h.mails.find(x => x.to === 'dana@x.com')!;
    expect(m.subject).toBe('פרסומת: מבצע חנוכה');
    expect(m.html).toContain('היי דנה,');
    expect(m.text).toContain('לפרטים: https://example.com/a?x=1&y=2');
    expect(m.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const unsub = m.headers['List-Unsubscribe'].slice(1, -1);
    expect(unsub.startsWith('https://crm.example.com/api/marketing-generate?route=email&u=')).toBe(true);
    expect(m.html).toContain(unsub.replace(/&/g, '&amp;'));

    const sends = h.db.rows('email_sends');
    expect(sends.every(s => s.status === 'sent' && String(s.message_id).startsWith('0107msg-'))).toBe(true);
    expect(h.db.rows('email_campaigns')[0].status).toBe('sent');
  });

  it('שגיאת הגבלת קצב עוצרת את הדיוור (מושהה), בלי לשרוף את התור', async () => {
    const c = await newCampaign({ ...EMPTY_AUDIENCE, clients: true });
    await call('POST', { body: { action: 'start', id: c.id, expectedCount: 2 } });
    h.failNext = '454 Throttling failure: Maximum sending rate exceeded';
    const b = await call('POST', { body: { action: 'batch', id: c.id } });
    expect(b.body.status).toBe('paused');
    expect(h.db.rows('email_sends').filter(s => s.status === 'failed')).toHaveLength(1);
    // מנה נוספת בזמן השהיה לא שולחת כלום
    expect((await call('POST', { body: { action: 'batch', id: c.id } })).body.sent).toBe(0);
  });

  it('מי שהוסר אחרי שהדיוור התחיל — לא מקבל', async () => {
    const c = await newCampaign({ ...EMPTY_AUDIENCE, clients: true });
    await call('POST', { body: { action: 'start', id: c.id, expectedCount: 2 } });
    h.db.rows('email_suppressions').push({ email: 'dana@x.com', reason: 'unsubscribed' });
    await call('POST', { body: { action: 'batch', id: c.id } });
    expect(h.mails.map(m => m.to)).toEqual(['yossi@x.com']);
  });

  it('מייל בדיקה: עד 5 כתובות, עם [בדיקה] בנושא, בלי לרשום משלוחים', async () => {
    const r = await call('POST', { body: { action: 'test', to: ['me@x.com', 'bad'], subject: 'נושא', body: 'גוף' } });
    expect(r.body.to).toEqual(['me@x.com']);
    expect(h.mails[0].subject).toBe('[בדיקה] פרסומת: נושא');
    expect(h.db.rows('email_sends')).toHaveLength(0);
  });
});

describe('הסרה מהרשימה', () => {
  it('GET רק מציג דף; POST מסיר, רושם בתיק הליד, ומוציא מהדיוור הבא', async () => {
    const c = await newCampaign({ ...EMPTY_AUDIENCE, clients: true });
    await call('POST', { body: { action: 'start', id: c.id, expectedCount: 2 } });
    await call('POST', { body: { action: 'batch', id: c.id } });
    const url = h.mails.find(m => m.to === 'dana@x.com')!.headers['List-Unsubscribe'].slice(1, -1);
    const u = new URL(url).searchParams.get('u')!;

    h.user = null;
    const get = await call('GET', { query: `&u=${u}` });
    expect(get.statusCode).toBe(200);
    expect(get.body).toContain('כן, להסיר אותי');
    expect(h.db.rows('email_suppressions')).toHaveLength(0);

    const post = await call('POST', { query: `&u=${u}`, body: 'List-Unsubscribe=One-Click' });
    expect(post.statusCode).toBe(200);
    expect(h.db.rows('email_suppressions')[0]).toMatchObject({ email: 'dana@x.com', reason: 'unsubscribed', campaign_id: c.id });
    expect(h.db.rows('activities')[0]).toMatchObject({ lead_id: 'l1', type: 'email' });
    expect(h.db.rows('email_sends').find(s => s.email === 'dana@x.com')!.unsubscribed_at).toBeTruthy();

    h.user = ADMIN;
    expect((await call('POST', { body: { action: 'audience', audience: { clients: true } } })).body.count).toBe(1);
    // מי שהסיר את עצמו — מנהל לא יכול להחזיר
    expect((await call('POST', { body: { action: 'unsuppress', email: 'dana@x.com' } })).statusCode).toBe(409);
  });

  it('קישור מזויף — 400, בלי להסיר', async () => {
    h.user = null;
    const r = await call('POST', { query: '&u=abc.def.ghi' });
    expect(r.statusCode).toBe(400);
    expect(h.db.rows('email_suppressions')).toHaveLength(0);
  });
});

describe('אירועים מ-Amazon (SNS)', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certUrl = 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-test.pem';

  function signed(message: Any, type = 'Notification') {
    const env: Any = {
      Type: type, MessageId: 'm1', TopicArn: 'arn:aws:sns:eu-central-1:1:ses-events',
      Message: JSON.stringify(message), Timestamp: new Date().toISOString(),
      SignatureVersion: '2', SigningCertURL: certUrl,
    };
    if (type === 'SubscriptionConfirmation') { env.Token = 't'; env.SubscribeURL = 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription&Token=t'; }
    env.Signature = createSign('RSA-SHA256').update(snsStringToSign(env)).sign(privateKey, 'base64');
    return JSON.stringify(env); // SNS שולח text/plain — מגיע כמחרוזת
  }

  const fetched: string[] = [];
  vi.stubGlobal('fetch', async (u: string) => {
    fetched.push(u);
    return { ok: true, status: 200, text: async () => publicKey.export({ type: 'spki', format: 'pem' }).toString() };
  });

  async function sentCampaign() {
    const c = await newCampaign({ ...EMPTY_AUDIENCE, clients: true });
    await call('POST', { body: { action: 'start', id: c.id, expectedCount: 2 } });
    await call('POST', { body: { action: 'batch', id: c.id } });
    return h.db.rows('email_sends').find(s => s.email === 'dana@x.com')!;
  }

  it('בלי המפתח בכתובת — 403', async () => {
    h.user = null;
    expect((await call('POST', { query: '&sns=wrong', body: '{}' })).statusCode).toBe(403);
  });

  it('חתימה מזויפת — 400', async () => {
    const send = await sentCampaign();
    h.user = null;
    const body = JSON.parse(signed({ eventType: 'Bounce', mail: { messageId: send.message_id }, bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'dana@x.com' }] } }));
    body.Message = body.Message.replace('dana', 'yossi');
    expect((await call('POST', { query: `&sns=${webhookKey()}`, body: JSON.stringify(body) })).statusCode).toBe(400);
    expect(h.db.rows('email_suppressions')).toHaveLength(0);
  });

  it('אישור מנוי SNS', async () => {
    h.user = null;
    fetched.length = 0;
    const r = await call('POST', { query: `&sns=${webhookKey()}`, body: signed({}, 'SubscriptionConfirmation') });
    expect(r.statusCode).toBe(200);
    expect(fetched).toContain('https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription&Token=t');
  });

  it('חזרה קבועה → רשימת הסרה; פתיחה והקלקה → נרשמות', async () => {
    const send = await sentCampaign();
    h.user = null;
    const key = `&sns=${webhookKey()}`;
    await call('POST', { query: key, body: signed({ eventType: 'Click', mail: { messageId: send.message_id }, click: {} }) });
    await call('POST', { query: key, body: signed({ eventType: 'Bounce', mail: { messageId: send.message_id }, bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: 'Dana@x.com' }] } }) });
    // חזרה זמנית — לא מסירה
    const yossi = h.db.rows('email_sends').find(s => s.email === 'yossi@x.com')!;
    await call('POST', { query: key, body: signed({ eventType: 'Bounce', mail: { messageId: yossi.message_id }, bounce: { bounceType: 'Transient', bouncedRecipients: [{ emailAddress: 'yossi@x.com' }] } }) });

    const after = h.db.rows('email_sends').find(s => s.id === send.id)!;
    expect(after.clicked_at).toBeTruthy();
    expect(after.opened_at).toBeTruthy();
    expect(after.bounced_at).toBeTruthy();
    expect(h.db.rows('email_suppressions')).toEqual([expect.objectContaining({ email: 'dana@x.com', reason: 'bounced' })]);

    h.user = ADMIN;
    const stats = (await call('GET', { query: `&campaign=${send.campaign_id}` })).body.stats;
    expect(stats).toMatchObject({ total: 2, sent: 2, opened: 1, clicked: 1, bounced: 1 });
  });
});

describe('ייבוא רשימה', () => {
  it('חובה לציין מקור הסכמה; לא דורס מנוי קיים', async () => {
    expect((await call('POST', { body: { action: 'import', text: 'a@x.com' } })).statusCode).toBe(400);
    const r = await call('POST', { body: { action: 'import', text: 'a@x.com,אבי\nb@x.com', consent: 'נרשמו בדף הנחיתה', listName: 'ראשית' } });
    expect(r.body.imported).toBe(2);
    await call('POST', { body: { action: 'import', text: 'a@x.com,שם אחר', consent: 'אחר' } });
    expect(h.db.rows('email_subscribers').find(s => s.email === 'a@x.com')).toMatchObject({ name: 'אבי', consent: 'נרשמו בדף הנחיתה' });
    expect((await call('POST', { body: { action: 'audience', audience: { subscribers: true } } })).body.count).toBe(2);
  });
});
