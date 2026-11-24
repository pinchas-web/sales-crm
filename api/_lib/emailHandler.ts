/**
 * דיוור במייל: נקודת קצה אחת. מוגשת דרך /api/marketing-generate?route=email,
 * כדי לא להוסיף פונקציית שרת (Vercel מגביל ל-12 בתוכנית החינמית, וכבר יש 12).
 *
 * ── ציבורי (בלי התחברות) ──
 * GET  ?u=<token>      → דף אישור הסרה
 * POST ?u=<token>      → הסרה (מהדף, או "הסרה בלחיצה אחת" של Gmail)
 * POST ?sns=<key>      → אירועים מ-Amazon SNS: נמסר / נפתח / הוקלק / חזר / ספאם. חתימה נבדקת.
 *
 * ── CRM (הרשאת שיווק: מנהל / ניהול משרד) ──
 * GET  ?config=1 · ?list=1 · ?campaign=<id> · ?suppressions=1
 * POST { action:'save', campaign } · { action:'delete', id } · { action:'audience', audience }
 * POST { action:'test', to[], subject, preheader, body }
 * ── מנהל בלבד (הרשאת sendEmail) ──
 * POST { action:'start', id, expectedCount } · { action:'batch', id } · { action:'pause'|'resume', id }
 * POST { action:'import', text, consent, listName } · { action:'suppress'|'unsuppress', email }
 */
import { randomUUID } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { validateRequest } from './auth';
import { permsFor } from './permissions';
import { supabaseAdmin } from './supabaseAdmin';
import {
  EMAIL_RE, legalSubject, normalizeEmail, parseImport, renderEmail, renderText, resolveAudience, sanitizeAudience,
  type Audience,
} from './emailTemplate';
import {
  EMAIL_ROUTE, checkWebhookKey, isSafeSubscribeUrl, parseSesEvent, parseSnsBody, senderInfo, sendMarketingMail,
  sesConfigured, unsubscribeToken, verifySns, verifyUnsubscribeToken, webhookKey,
} from './emailSes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const BATCH_SIZE = 25;
const STALE_MS = 15 * 60_000;
const PAGE = 1000;
const LIMITS = { name: 120, subject: 200, preheader: 200, body: 60_000 };

// ─── עזרים ───────────────────────────────────────────────────────────────────

function q(req: VercelRequest, key: string): string | undefined {
  const fromQuery = req.query?.[key];
  if (typeof fromQuery === 'string') return fromQuery;
  if (Array.isArray(fromQuery)) return fromQuery[0];
  try { return new URL(req.url ?? '', 'http://x').searchParams.get(key) ?? undefined; } catch { return undefined; }
}

function baseUrl(req: VercelRequest): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  const h = Array.isArray(host) ? host[0] : host;
  if (!h || !/^[\w.-]+(:\d+)?$/.test(h)) return '';
  const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] || (h.startsWith('localhost') ? 'http' : 'https');
  return `${proto}://${h}`;
}

const unsubUrl = (base: string, email: string, sendId?: string) => `${base}${EMAIL_ROUTE}&u=${unsubscribeToken(email, sendId)}`;
const logoUrl = (base: string) => (base ? `${base}/contract/logo-crop.jpg` : undefined);

function clip(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function dbErr(where: string, error: { message?: string } | null) {
  if (error) throw new Error(`${where}: ${error.message ?? 'db error'}`);
}

/** supabase מחזיר עד 1000 שורות בבקשה — קוראים בעמודים */
async function fetchAll(table: string, columns: string, apply?: (qb: Row) => Row): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    let qb: Row = supabaseAdmin.from(table).select(columns);
    if (apply) qb = apply(qb);
    const { data, error } = await qb.range(from, from + PAGE - 1);
    dbErr(`${table} select`, error);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

async function suppressedSet(): Promise<Set<string>> {
  return new Set((await fetchAll('email_suppressions', 'email')).map(r => String(r.email)));
}

async function addSuppressions(rows: { email: string; reason: string; detail?: string; campaign_id?: string | null }[]) {
  if (!rows.length) return;
  const { error } = await supabaseAdmin.from('email_suppressions').upsert(
    rows.map(r => ({ email: normalizeEmail(r.email), reason: r.reason, detail: r.detail ?? '', campaign_id: r.campaign_id ?? null, created_at: new Date().toISOString() })),
    { onConflict: 'email', ignoreDuplicates: true },
  );
  dbErr('suppress', error);
}

async function buildAudience(a: Audience) {
  const [leads, clients, subscribers, suppressed] = await Promise.all([
    fetchAll('leads', 'id, name, email, status, interested_in'),
    a.clients || a.leads ? fetchAll('clients', 'lead_id, product_id') : Promise.resolve([]),
    a.subscribers ? fetchAll('email_subscribers', 'email, name') : Promise.resolve([]),
    suppressedSet(),
  ]);
  return resolveAudience(a, {
    leads: leads as never, clients: clients as never, subscribers: subscribers as never, suppressed,
  });
}

async function getCampaign(id: unknown): Promise<Row | null> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data, error } = await supabaseAdmin.from('email_campaigns').select('*').eq('id', id).maybeSingle();
  dbErr('campaign', error);
  return (data as Row) ?? null;
}

interface Stats {
  total: number; queued: number; sending: number; sent: number; failed: number; uncertain: number;
  delivered: number; opened: number; clicked: number; bounced: number; complained: number; unsubscribed: number;
}

async function campaignStats(id: string): Promise<Stats> {
  const rows = await fetchAll('email_sends', 'status, delivered_at, opened_at, clicked_at, bounced_at, complained_at, unsubscribed_at', qb => qb.eq('campaign_id', id));
  const s: Stats = { total: rows.length, queued: 0, sending: 0, sent: 0, failed: 0, uncertain: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0, unsubscribed: 0 };
  for (const r of rows) {
    const st = String(r.status) as keyof Stats;
    if (st in s) s[st]++;
    if (r.delivered_at) s.delivered++;
    if (r.opened_at) s.opened++;
    if (r.clicked_at) s.clicked++;
    if (r.bounced_at) s.bounced++;
    if (r.complained_at) s.complained++;
    if (r.unsubscribed_at) s.unsubscribed++;
  }
  return s;
}

function footer() {
  const s = senderInfo();
  return { senderName: s.fromName, senderContact: s.contact };
}

// ─── דפים ציבוריים (הסרה) ────────────────────────────────────────────────────

function page(title: string, inner: string): string {
  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;background:#F7F5F1;font-family:Arial,Helvetica,sans-serif;color:#1C1815}main{max-width:460px;margin:12vh auto;background:#fff;border-top:5px solid #C7263A;border-radius:16px;padding:32px 24px;text-align:center}h1{font-size:22px;margin:0 0 12px}p{font-size:16px;line-height:1.6;color:#4a423c}button{background:#C7263A;color:#fff;border:0;border-radius:10px;padding:14px 28px;font-size:17px;font-weight:bold;cursor:pointer}</style></head>
<body><main>${inner}</main></body></html>`;
}

function sendHtml(res: VercelResponse, status: number, html: string) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  return res.status(status).send(html);
}

async function handleUnsubscribe(req: VercelRequest, res: VercelResponse, token: string) {
  const parsed = verifyUnsubscribeToken(token);
  if (!parsed) {
    return sendHtml(res, 400, page('קישור לא תקין', '<h1>הקישור לא תקין</h1><p>כדי להסיר את עצמך, אפשר פשוט להשיב למייל במילה "הסר".</p>'));
  }
  if (req.method === 'GET') {
    // לא מסירים ב-GET: סורקי קישורים של תיבות דואר "לוחצים" על קישורים לבד
    return sendHtml(res, 200, page('הסרה מרשימת התפוצה', `<h1>הסרה מרשימת התפוצה</h1><p>הכתובת <b dir="ltr">${parsed.email.replace(/[<>&"]/g, '')}</b> לא תקבל מאיתנו יותר מיילים שיווקיים.</p><form method="post"><button type="submit">כן, להסיר אותי</button></form>`));
  }

  let campaignId: string | null = null;
  if (parsed.sendId) {
    const { data } = await supabaseAdmin.from('email_sends').select('id, campaign_id, lead_id, unsubscribed_at').eq('id', parsed.sendId).maybeSingle();
    const send = data as Row | null;
    if (send) {
      campaignId = send.campaign_id ?? null;
      if (!send.unsubscribed_at) {
        await supabaseAdmin.from('email_sends').update({ unsubscribed_at: new Date().toISOString() }).eq('id', send.id);
        if (send.lead_id) {
          await supabaseAdmin.from('activities').insert({
            id: `act-unsub-${randomUUID()}`, lead_id: send.lead_id, date: new Date().toISOString(),
            note: 'הוסר/ה מרשימת התפוצה (קישור הסרה במייל)', created_by: 'system', type: 'email',
          });
        }
      }
    }
  }
  await addSuppressions([{ email: parsed.email, reason: 'unsubscribed', campaign_id: campaignId }]);
  console.log('[email] unsubscribed', parsed.email.replace(/^(.).*@/, '$1***@'));
  return sendHtml(res, 200, page('הוסרת מהרשימה', '<h1>הוסרת מרשימת התפוצה</h1><p>לא נשלח אלייך יותר מיילים שיווקיים. אם זו הייתה טעות, אפשר להשיב לכל מייל שלנו ונחזיר אותך.</p>'));
}

async function handleSns(req: VercelRequest, res: VercelResponse) {
  const env = parseSnsBody(req.body);
  if (!env || !(await verifySns(env))) {
    console.error('[email] SNS: bad or unsigned message');
    return res.status(400).json({ error: 'bad_signature' });
  }
  if (env.Type === 'SubscriptionConfirmation') {
    if (!isSafeSubscribeUrl(env.SubscribeURL)) return res.status(400).json({ error: 'bad_subscribe_url' });
    const r = await fetch(env.SubscribeURL);
    console.log('[email] SNS subscription confirmed:', r.status, env.TopicArn);
    return res.status(200).json({ ok: true });
  }
  if (env.Type !== 'Notification') return res.status(200).json({ ok: true });

  const ev = parseSesEvent(env.Message);
  if (!ev) return res.status(200).json({ ok: true, ignored: true });

  let send: Row | null = null;
  if (ev.messageId) {
    const { data } = await supabaseAdmin.from('email_sends').select('*').eq('message_id', ev.messageId).maybeSingle();
    send = (data as Row) ?? null;
  }
  if (!send && ev.sendId && /^[0-9a-f-]{36}$/i.test(ev.sendId)) {
    const { data } = await supabaseAdmin.from('email_sends').select('*').eq('id', ev.sendId).maybeSingle();
    send = (data as Row) ?? null;
  }

  const col = ({ delivered: 'delivered_at', opened: 'opened_at', clicked: 'clicked_at', bounced: 'bounced_at', complained: 'complained_at' } as Record<string, string>)[ev.kind];
  if (send && col && !send[col]) {
    const patch: Row = { [col]: ev.at };
    // הקלקה בלי פתיחה רשומה (תמונות חסומות) — עדיין פתח
    if (ev.kind === 'clicked' && !send.opened_at) patch.opened_at = ev.at;
    await supabaseAdmin.from('email_sends').update(patch).eq('id', send.id);
  }
  if (ev.suppress.length) {
    await addSuppressions(ev.suppress.map(s => ({ ...s, campaign_id: send?.campaign_id ?? null })));
  }
  return res.status(200).json({ ok: true });
}

// ─── שליחה במנות ─────────────────────────────────────────────────────────────

async function sendBatch(c: Row, base: string) {
  // מה שנתקע באמצע שליחה (השרת נפל) — לא שולחים שוב אוטומטית, כדי לא לשלוח פעמיים
  const staleBefore = new Date(Date.now() - STALE_MS).toISOString();
  const { data: stuck } = await supabaseAdmin.from('email_sends').select('id, claimed_at').eq('campaign_id', c.id).eq('status', 'sending');
  const stale = ((stuck ?? []) as Row[]).filter(r => !r.claimed_at || r.claimed_at < staleBefore).map(r => r.id);
  if (stale.length) await supabaseAdmin.from('email_sends').update({ status: 'uncertain', error: 'השליחה נקטעה. לא ידוע אם נשלח' }).in('id', stale);

  const { data: next, error } = await supabaseAdmin.from('email_sends').select('id').eq('campaign_id', c.id).eq('status', 'queued').limit(BATCH_SIZE);
  dbErr('queue', error);
  const ids = ((next ?? []) as Row[]).map(r => r.id);
  let claimed: Row[] = [];
  if (ids.length) {
    // "תפיסה": רק שורות שעדיין בתור. אם שני חלונות שולחים במקביל, כל שורה נתפסת פעם אחת
    const { data, error: ce } = await supabaseAdmin.from('email_sends')
      .update({ status: 'sending', claimed_at: new Date().toISOString() })
      .in('id', ids).eq('status', 'queued').select('*');
    dbErr('claim', ce);
    claimed = (data ?? []) as Row[];
  }

  const suppressed = claimed.length ? await suppressedSet() : new Set<string>();
  const subject = legalSubject(c.subject);
  let sent = 0, failed = 0;
  for (const r of claimed) {
    if (suppressed.has(r.email)) {
      await supabaseAdmin.from('email_sends').update({ status: 'failed', error: 'ברשימת ההסרה' }).eq('id', r.id);
      failed++;
      continue;
    }
    const url = unsubUrl(base, r.email, r.id);
    try {
      const messageId = await sendMarketingMail({
        to: r.email, subject, campaignId: c.id, sendId: r.id, unsubscribeUrl: url,
        html: renderEmail({ subject: c.subject, preheader: c.preheader, body: c.body, name: r.name, unsubscribeUrl: url, logoUrl: logoUrl(base), footer: footer() }),
        text: renderText(c.body, r.name ? r.name.split(/\s+/)[0] : '', url, footer()),
      });
      await supabaseAdmin.from('email_sends').update({ status: 'sent', sent_at: new Date().toISOString(), message_id: messageId }).eq('id', r.id);
      sent++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await supabaseAdmin.from('email_sends').update({ status: 'failed', error: msg.slice(0, 300) }).eq('id', r.id);
      failed++;
      // הגבלת קצב / חשבון מושעה — עוצרים את המנה ולא שורפים את כל התור
      if (/throttl|rate|sending paused|suspend|454|421/i.test(msg)) {
        await supabaseAdmin.from('email_campaigns').update({ status: 'paused', updated_at: new Date().toISOString() }).eq('id', c.id);
        break;
      }
    }
  }

  const stats = await campaignStats(c.id);
  let status = c.status;
  if (stats.queued === 0 && stats.sending === 0) {
    status = 'sent';
    await supabaseAdmin.from('email_campaigns').update({ status, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', c.id);
  } else {
    const fresh = await getCampaign(c.id);
    status = fresh?.status ?? status;
  }
  return { sent, failed, status, stats };
}

// ─── הנתב ────────────────────────────────────────────────────────────────────

export default async function emailHandler(req: VercelRequest, res: VercelResponse) {
  try {
    const token = q(req, 'u');
    if (token !== undefined) {
      if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'method' });
      return await handleUnsubscribe(req, res, token);
    }
    const snsKey = q(req, 'sns');
    if (snsKey !== undefined) {
      if (req.method !== 'POST' || !checkWebhookKey(snsKey)) return res.status(403).json({ error: 'forbidden' });
      return await handleSns(req, res);
    }

    const user = await validateRequest(req.headers.authorization);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    const perms = permsFor(user.role);
    if (!perms?.marketing) return res.status(403).json({ error: 'אין הרשאה לדיוור' });
    const canSend = !!perms.sendEmail;
    const base = baseUrl(req);

    if (req.method === 'GET') {
      if (q(req, 'config')) {
        const s = senderInfo();
        return res.status(200).json({
          configured: sesConfigured(), canSend, fromEmail: s.fromEmail, fromName: s.fromName,
          hasContact: !!process.env.MARKETING_SENDER_CONTACT, tracking: !!s.configurationSet,
          webhookUrl: canSend && base ? `${base}${EMAIL_ROUTE}&sns=${webhookKey()}` : undefined,
        });
      }
      if (q(req, 'list')) {
        const { data, error } = await supabaseAdmin.from('email_campaigns').select('id, name, subject, status, total, created_at, started_at, finished_at').order('created_at', { ascending: false });
        dbErr('campaigns', error);
        return res.status(200).json({ items: data ?? [] });
      }
      const cid = q(req, 'campaign');
      if (cid) {
        const c = await getCampaign(cid);
        if (!c) return res.status(404).json({ error: 'not_found' });
        const stats = c.status === 'draft' ? null : await campaignStats(c.id);
        let failures: Row[] = [];
        if (stats && (stats.failed || stats.uncertain)) {
          const { data } = await supabaseAdmin.from('email_sends').select('email, status, error').eq('campaign_id', c.id).in('status', ['failed', 'uncertain']).limit(50);
          failures = (data ?? []) as Row[];
        }
        return res.status(200).json({ campaign: c, stats, failures });
      }
      if (q(req, 'suppressions')) {
        if (!canSend) return res.status(403).json({ error: 'מנהל בלבד' });
        const rows = await fetchAll('email_suppressions', 'email, reason, detail, created_at');
        const subs = await fetchAll('email_subscribers', 'email');
        rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        const byReason: Record<string, number> = {};
        rows.forEach(r => { byReason[r.reason] = (byReason[r.reason] ?? 0) + 1; });
        return res.status(200).json({ total: rows.length, byReason, recent: rows.slice(0, 100), subscribers: subs.length });
      }
      return res.status(400).json({ error: 'bad_request' });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
    const b = (req.body ?? {}) as Row;
    const now = new Date().toISOString();

    switch (b.action) {
      case 'save': {
        const input = (b.campaign ?? {}) as Row;
        const fields = {
          name: clip(input.name, LIMITS.name), subject: clip(input.subject, LIMITS.subject),
          preheader: clip(input.preheader, LIMITS.preheader), body: clip(input.body, LIMITS.body),
          audience: sanitizeAudience(input.audience), updated_at: now,
        };
        if (input.id) {
          const c = await getCampaign(input.id);
          if (!c) return res.status(404).json({ error: 'not_found' });
          if (c.status !== 'draft') return res.status(409).json({ error: 'אי אפשר לערוך דיוור שכבר נשלח' });
          const { error } = await supabaseAdmin.from('email_campaigns').update(fields).eq('id', c.id);
          dbErr('save', error);
          return res.status(200).json({ campaign: { ...c, ...fields } });
        }
        const row = { id: randomUUID(), ...fields, status: 'draft', total: 0, created_by: user.crm_user_id, created_at: now };
        const { error } = await supabaseAdmin.from('email_campaigns').insert(row);
        dbErr('create', error);
        return res.status(200).json({ campaign: row });
      }

      case 'delete': {
        const c = await getCampaign(b.id);
        if (!c) return res.status(404).json({ error: 'not_found' });
        if (c.status !== 'draft') return res.status(409).json({ error: 'רק טיוטה אפשר למחוק' });
        await supabaseAdmin.from('email_campaigns').delete().eq('id', c.id);
        return res.status(200).json({ ok: true });
      }

      case 'audience': {
        const r = await buildAudience(sanitizeAudience(b.audience));
        return res.status(200).json({
          count: r.recipients.length, suppressedCount: r.suppressedCount, invalidCount: r.invalidCount,
          sample: r.recipients.slice(0, 8).map(x => ({ email: x.email, name: x.name })),
        });
      }

      case 'test': {
        if (!sesConfigured()) return res.status(400).json({ error: 'החיבור ל-Amazon עדיין לא הוגדר' });
        const to = (Array.isArray(b.to) ? b.to : [b.to]).map(normalizeEmail).filter((e: string) => EMAIL_RE.test(e)).slice(0, 5);
        if (!to.length) return res.status(400).json({ error: 'צריך לפחות כתובת אחת לבדיקה' });
        const subject = clip(b.subject, LIMITS.subject), body = clip(b.body, LIMITS.body), preheader = clip(b.preheader, LIMITS.preheader);
        if (!subject.trim() || !body.trim()) return res.status(400).json({ error: 'חסרים נושא או תוכן' });
        for (const email of to) {
          const url = unsubUrl(base, email);
          const name = b.testName ? String(b.testName).slice(0, 60) : 'פנחס';
          await sendMarketingMail({
            to: email, subject: `[בדיקה] ${legalSubject(subject)}`, unsubscribeUrl: url,
            html: renderEmail({ subject, preheader, body, name, unsubscribeUrl: url, logoUrl: logoUrl(base), footer: footer() }),
            text: renderText(body, name.split(/\s+/)[0], url, footer()),
          });
        }
        return res.status(200).json({ ok: true, to });
      }

      case 'start': {
        if (!canSend) return res.status(403).json({ error: 'רק מנהל יכול לשלוח דיוור' });
        if (!sesConfigured()) return res.status(400).json({ error: 'החיבור ל-Amazon עדיין לא הוגדר' });
        const c = await getCampaign(b.id);
        if (!c) return res.status(404).json({ error: 'not_found' });
        if (c.status !== 'draft') return res.status(409).json({ error: 'הדיוור הזה כבר יצא לדרך' });
        if (!c.subject.trim() || !c.body.trim()) return res.status(400).json({ error: 'חסרים נושא או תוכן' });
        const { recipients } = await buildAudience(sanitizeAudience(c.audience));
        if (!recipients.length) return res.status(400).json({ error: 'אין נמענים בקהל שנבחר' });
        // הגנה מטעות: מה שאושר במסך חייב להתאים למה שהשרת מצא עכשיו
        if (Number(b.expectedCount) !== recipients.length) {
          return res.status(409).json({ error: `מספר הנמענים השתנה ל-${recipients.length}. בדקו שוב ואשרו.`, count: recipients.length });
        }
        // נועלים את הדיוור לפני שמכניסים נמענים, כדי ששתי לחיצות לא ייצרו תור כפול
        const { data: locked, error: le } = await supabaseAdmin.from('email_campaigns')
          .update({ status: 'sending', started_at: now, updated_at: now, total: recipients.length })
          .eq('id', c.id).eq('status', 'draft').select('id');
        dbErr('lock', le);
        if (!(locked as Row[] | null)?.length) return res.status(409).json({ error: 'הדיוור הזה כבר יצא לדרך' });
        for (let i = 0; i < recipients.length; i += 500) {
          const chunk = recipients.slice(i, i + 500).map(r => ({
            id: randomUUID(), campaign_id: c.id, email: r.email, name: r.name, lead_id: r.leadId ?? null, status: 'queued',
          }));
          const { error } = await supabaseAdmin.from('email_sends').insert(chunk);
          dbErr('queue insert', error);
        }
        console.log(`[email] campaign ${c.id} started by ${user.crm_user_id}: ${recipients.length} recipients`);
        return res.status(200).json({ ok: true, total: recipients.length });
      }

      case 'batch': {
        if (!canSend) return res.status(403).json({ error: 'רק מנהל יכול לשלוח דיוור' });
        const c = await getCampaign(b.id);
        if (!c) return res.status(404).json({ error: 'not_found' });
        if (c.status !== 'sending') return res.status(200).json({ sent: 0, failed: 0, status: c.status, stats: await campaignStats(c.id) });
        return res.status(200).json(await sendBatch(c, base));
      }

      case 'pause':
      case 'resume': {
        if (!canSend) return res.status(403).json({ error: 'רק מנהל יכול לשלוח דיוור' });
        const c = await getCampaign(b.id);
        if (!c) return res.status(404).json({ error: 'not_found' });
        const [from, to] = b.action === 'pause' ? ['sending', 'paused'] : ['paused', 'sending'];
        if (c.status !== from) return res.status(409).json({ error: 'מצב הדיוור השתנה. רעננו את המסך.' });
        await supabaseAdmin.from('email_campaigns').update({ status: to, updated_at: now }).eq('id', c.id);
        return res.status(200).json({ ok: true, status: to });
      }

      case 'import': {
        if (!canSend) return res.status(403).json({ error: 'רק מנהל יכול לייבא רשימה' });
        const consent = clip(b.consent, 300).trim();
        if (!consent) return res.status(400).json({ error: 'צריך לכתוב מאיפה הגיעה ההסכמה של האנשים ברשימה' });
        const { rows, bad } = parseImport(clip(b.text, 2_000_000));
        if (rows.length > 20_000) return res.status(400).json({ error: 'יותר מ-20,000 שורות. מחלקים לכמה ייבואים.' });
        const listName = clip(b.listName, 100).trim();
        for (let i = 0; i < rows.length; i += 500) {
          const { error } = await supabaseAdmin.from('email_subscribers').upsert(
            rows.slice(i, i + 500).map(r => ({ email: r.email, name: r.name, consent, list_name: listName, created_by: user.crm_user_id, created_at: now })),
            { onConflict: 'email', ignoreDuplicates: true },
          );
          dbErr('import', error);
        }
        return res.status(200).json({ imported: rows.length, bad: bad.slice(0, 20), badCount: bad.length });
      }

      case 'suppress': {
        if (!canSend) return res.status(403).json({ error: 'מנהל בלבד' });
        const email = normalizeEmail(b.email);
        if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'כתובת לא תקינה' });
        await addSuppressions([{ email, reason: 'manual', detail: `נוסף ידנית על ידי ${user.crm_user_id}` }]);
        return res.status(200).json({ ok: true });
      }

      case 'unsuppress': {
        if (!canSend) return res.status(403).json({ error: 'מנהל בלבד' });
        const email = normalizeEmail(b.email);
        const { data } = await supabaseAdmin.from('email_suppressions').select('email, reason').eq('email', email).maybeSingle();
        const row = data as Row | null;
        if (!row) return res.status(404).json({ error: 'not_found' });
        // מי שהסיר את עצמו או סימן ספאם — רק הוא יכול לחזור (החוק). מחזירים רק מה שהוסף ידנית.
        if (row.reason !== 'manual') return res.status(409).json({ error: 'אפשר להחזיר רק כתובת שנוספה ידנית. מי שהסיר את עצמו צריך להירשם מחדש.' });
        await supabaseAdmin.from('email_suppressions').delete().eq('email', email);
        return res.status(200).json({ ok: true });
      }

      default:
        return res.status(400).json({ error: 'unknown_action' });
    }
  } catch (err) {
    console.error('[email] error:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'server_error' });
  }
}
