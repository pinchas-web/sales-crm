/**
 * תבנית מייל הדיוור — קובץ טהור (בלי Node ובלי דפדפן), כדי שהשרת ישלח
 * בדיוק את מה שהמסך מציג בתצוגה המקדימה.
 *
 * כתיבת התוכן (פשוט בכוונה, כדי שלא צריך לדעת HTML):
 *   שורה ריקה                → פסקה חדשה
 *   # כותרת                  → כותרת
 *   **מודגש**                → הדגשה
 *   [טקסט](https://...)      → קישור
 *   [[טקסט הכפתור | https://...]]  (בשורה לבד) → כפתור
 *   {{שם}}                   → השם הפרטי של הנמען (ריק אם אין)
 */

export const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

export const BRAND = {
  primary: '#C7263A',
  gold: '#D2AB62',
  bg: '#F7F5F1',
  text: '#1C1815',
  muted: '#7A7068',
  border: '#E5DDD4',
};

/** החוק (סעיף 30א) מחייב שהמילה "פרסומת" תופיע בתחילת שורת הנושא */
export function legalSubject(subject: string): string {
  const s = subject.trim();
  return /^פרסומת/.test(s) ? s : `פרסומת: ${s}`;
}

export function normalizeEmail(e: unknown): string {
  return typeof e === 'string' ? e.trim().toLowerCase() : '';
}

export function firstName(full: string | undefined | null): string {
  return (full ?? '').trim().split(/\s+/)[0] ?? '';
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const SAFE_URL = /^(https?:\/\/|mailto:)[^\s"<>]+$/i;

function personalize(text: string, name: string): string {
  return text
    .replace(/\{\{\s*(שם|name)\s*\}\}/gi, name)
    // "היי ," כשאין שם → "היי,"
    .replace(/ +([,.!?])/g, '$1');
}

/** שורה אחת → HTML (אחרי escape): הדגשות וקישורים */
function inline(line: string): string {
  let out = esc(line);
  out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text: string, url: string) => {
    const u = url.replace(/&amp;/g, '&');
    return SAFE_URL.test(u)
      ? `<a href="${esc(u)}" style="color:${BRAND.primary};text-decoration:underline">${text}</a>`
      : m;
  });
  return out;
}

const BUTTON_RE = /^\[\[\s*(.+?)\s*\|\s*(\S+)\s*\]\]$/;

/** גוף ההודעה → HTML */
export function renderBody(body: string, name = ''): string {
  const text = personalize(body.replace(/\r\n?/g, '\n'), name);
  const blocks = text.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  return blocks.map(block => {
    const btn = block.match(BUTTON_RE);
    if (btn && SAFE_URL.test(btn[2])) {
      return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px auto 20px"><tr><td style="background:${BRAND.primary};border-radius:10px">`
        + `<a href="${esc(btn[2])}" style="display:inline-block;padding:14px 32px;color:#ffffff;font-weight:bold;font-size:17px;text-decoration:none">${esc(btn[1])}</a>`
        + `</td></tr></table>`;
    }
    if (block.startsWith('# ')) {
      return `<h2 style="margin:0 0 14px;font-size:22px;line-height:1.35;color:${BRAND.text}">${inline(block.slice(2).trim())}</h2>`;
    }
    return `<p style="margin:0 0 16px;font-size:17px;line-height:1.7;color:${BRAND.text}">${block.split('\n').map(inline).join('<br>')}</p>`;
  }).join('\n');
}

/** גרסת טקסט פשוט (לתוכנות מייל שלא מציגות HTML, ומשפרת הגעה לתיבה) */
export function renderText(body: string, name: string, unsubscribeUrl: string, footer: FooterInfo): string {
  const text = personalize(body.replace(/\r\n?/g, '\n'), name)
    .replace(/^\[\[\s*(.+?)\s*\|\s*(\S+)\s*\]\]$/gm, '$1: $2')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^# /gm, '');
  return `${text.trim()}\n\n---\n${footerLines(footer).join('\n')}\nלהסרה מרשימת התפוצה: ${unsubscribeUrl}\n`;
}

export interface FooterInfo {
  senderName: string;
  /** כתובת או פרטי קשר של השולח — החוק מחייב */
  senderContact: string;
}

function footerLines(f: FooterInfo): string[] {
  return [f.senderName, f.senderContact].map(s => s.trim()).filter(Boolean);
}

export interface RenderInput {
  subject: string;
  preheader: string;
  body: string;
  name: string;
  unsubscribeUrl: string;
  logoUrl?: string;
  footer: FooterInfo;
}

/** המייל המלא: עטיפה ממותגת, מימין לשמאל, עם שורת הסרה בתחתית */
export function renderEmail(input: RenderInput): string {
  const name = firstName(input.name);
  const pre = esc(personalize(input.preheader, name));
  const logo = input.logoUrl
    ? `<tr><td align="center" style="padding:28px 24px 8px"><img src="${esc(input.logoUrl)}" alt="${esc(input.footer.senderName)}" width="160" style="display:block;max-width:160px;height:auto;border:0"></td></tr>`
    : '';
  const footer = footerLines(input.footer).map(esc).join(' · ');
  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(legalSubject(input.subject))}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${pre}&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.bg}" dir="rtl">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:16px;border-top:5px solid ${BRAND.primary}" dir="rtl">
${logo}
<tr><td dir="rtl" style="padding:20px 32px 12px;text-align:right;font-family:Arial,Helvetica,sans-serif">
${renderBody(input.body, name)}
</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px" dir="rtl">
<tr><td dir="rtl" style="padding:18px 24px;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.6;color:${BRAND.muted}">
${footer ? `${footer}<br>` : ''}
קיבלת את המייל הזה כי נרשמת או היית בקשר איתנו.
<a href="${esc(input.unsubscribeUrl)}" style="color:${BRAND.muted};text-decoration:underline">להסרה מרשימת התפוצה</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// ─── קהל היעד ────────────────────────────────────────────────────────────────

export interface Audience {
  /** לקוחות: לידים שיש להם עסקה סגורה (טבלת clients) */
  clients: boolean;
  /** לידים שעדיין לא לקוחות */
  leads: boolean;
  /** רשימת התפוצה המיובאת */
  subscribers: boolean;
  /** לקוחות: רק מי שקנה אחד מהמוצרים האלה. לידים: רק מי שהתעניין בהם. ריק = כולם */
  productIds: string[];
  /** לידים: רק בסטטוסים האלה. ריק = כולם */
  leadStatuses: string[];
}

export const EMPTY_AUDIENCE: Audience = { clients: true, leads: false, subscribers: false, productIds: [], leadStatuses: [] };

export function sanitizeAudience(a: unknown): Audience {
  const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
  const strs = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 200) : [];
  return {
    clients: o.clients === true,
    leads: o.leads === true,
    subscribers: o.subscribers === true,
    productIds: strs(o.productIds),
    leadStatuses: strs(o.leadStatuses),
  };
}

export interface Recipient { email: string; name: string; leadId?: string }

interface LeadLike { id: string; name?: string | null; email?: string | null; status?: string | null; interested_in?: unknown; interestedIn?: unknown }
interface ClientLike { lead_id?: string | null; leadId?: string | null; product_id?: string | null; productId?: string | null }
interface SubscriberLike { email: string; name?: string | null }

/** מי ברשימה: איחוד לפי מייל, בלי כפילויות ובלי מי שברשימת ההסרה */
export function resolveAudience(
  a: Audience,
  data: { leads: LeadLike[]; clients: ClientLike[]; subscribers: SubscriberLike[]; suppressed: Set<string> },
): { recipients: Recipient[]; suppressedCount: number; invalidCount: number } {
  const out = new Map<string, Recipient>();
  let suppressedCount = 0;
  let invalidCount = 0;
  const seenBad = new Set<string>();
  const add = (emailRaw: unknown, name: string, leadId?: string) => {
    const email = normalizeEmail(emailRaw);
    if (!email) return;
    if (!EMAIL_RE.test(email)) { if (!seenBad.has(email)) { seenBad.add(email); invalidCount++; } return; }
    if (out.has(email)) return;
    if (data.suppressed.has(email)) { if (!seenBad.has(email)) { seenBad.add(email); suppressedCount++; } return; }
    out.set(email, { email, name: name.trim(), leadId });
  };

  const products = new Set(a.productIds);
  const statuses = new Set(a.leadStatuses);
  const clientLeadIds = new Set<string>();
  const boughtFilter = new Set<string>();
  for (const c of data.clients) {
    const lid = c.lead_id ?? c.leadId;
    if (!lid) continue;
    clientLeadIds.add(lid);
    if (!products.size || products.has(String(c.product_id ?? c.productId ?? ''))) boughtFilter.add(lid);
  }

  for (const l of data.leads) {
    const isClient = clientLeadIds.has(l.id);
    if (isClient && a.clients && boughtFilter.has(l.id)) {
      add(l.email, l.name ?? '', l.id);
    } else if (!isClient && a.leads) {
      if (statuses.size && !statuses.has(String(l.status ?? ''))) continue;
      const interested = (Array.isArray(l.interested_in) ? l.interested_in : Array.isArray(l.interestedIn) ? l.interestedIn : []) as string[];
      if (products.size && !interested.some(p => products.has(p))) continue;
      add(l.email, l.name ?? '', l.id);
    }
  }
  if (a.subscribers) for (const s of data.subscribers) add(s.email, s.name ?? '');

  return { recipients: [...out.values()], suppressedCount, invalidCount };
}

// ─── ייבוא רשימה ─────────────────────────────────────────────────────────────

/** טקסט שהודבק (או CSV): בכל שורה מייל, ואפשר גם שם. מפרידים: פסיק, טאב, נקודה-פסיק */
export function parseImport(text: string): { rows: { email: string; name: string }[]; bad: string[] } {
  const rows = new Map<string, { email: string; name: string }>();
  const bad: string[] = [];
  let first = true;
  for (const raw of (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const isFirst = first;
    first = false;
    const cells = line.split(/[,\t;]/).map(c => c.trim().replace(/^"|"$/g, '').trim());
    const emailCell = cells.find(c => EMAIL_RE.test(c));
    if (!emailCell) {
      // שורת כותרת (email,name) בשורה הראשונה — מדלגים בשקט
      if (!(isFirst && /mail|מייל|אימייל/i.test(line))) bad.push(line);
      continue;
    }
    const email = normalizeEmail(emailCell);
    const name = cells.filter(c => c !== emailCell && c && !EMAIL_RE.test(c)).join(' ').trim();
    if (!rows.has(email)) rows.set(email, { email, name });
  }
  return { rows: [...rows.values()], bad };
}
