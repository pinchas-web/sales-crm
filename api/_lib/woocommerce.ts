import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { Product } from '../../src/types';
import { mergeWooProducts, priceInput, SHOP_ORIGIN, shopProductLink, type WooItem } from '../../src/wooCatalog';
import { supabaseAdmin } from './supabaseAdmin';
import { validateRequest } from './auth';

const CRM_ORIGIN = 'https://sales-crm-seven-drab.vercel.app';
const TABLE = 'woo_crm_connector';
const TTL = 30_000;
type Credential = { key: string; secret: string };
type Row = { credential: string | null; pending_hash: string | null; pending_until: string | null; snapshot: WooItem[]; refreshed_at: string | null; legacy_links: Record<string, string> };
type Snapshot = { items: WooItem[]; connected: boolean; refreshedAt: string | null; stale: boolean; links: Record<string, string> };

function key() {
  const hex = process.env.WOO_CREDENTIAL_KEY ?? '';
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error('WooCommerce key not configured');
  return Buffer.from(hex, 'hex');
}

function encrypt(value: Credential) {
  const iv = randomBytes(12);
  const encryptor = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([encryptor.update(JSON.stringify(value), 'utf8'), encryptor.final()]);
  return Buffer.concat([iv, encryptor.getAuthTag(), body]).toString('base64');
}
function decrypt(value: string): Credential {
  const raw = Buffer.from(value, 'base64');
  const decryptor = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  decryptor.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decryptor.update(raw.subarray(28)), decryptor.final()]).toString('utf8')) as Credential;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function row(): Promise<Row> {
  const { data, error } = await supabaseAdmin.from(TABLE).select('credential,pending_hash,pending_until,snapshot,refreshed_at,legacy_links').eq('id', 1).single();
  if (error || !data) throw new Error('Could not read WooCommerce connection');
  return data as Row;
}
export async function wcRequest(path: string, credentials: Credential, init: RequestInit = {}) {
  if (!/^\/products(?:\/\d+)?(?:\?[a-zA-Z0-9_,=&.-]+)?$/.test(path)) throw new Error('Unrecognized WooCommerce request path');
  const res = await fetch(SHOP_ORIGIN + '/wp-json/wc/v3' + path, {
    ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8500),
    headers: { 'Accept': 'application/json', 'Content-Type': 'application/json',
      Authorization: 'Basic ' + Buffer.from(`${credentials.key}:${credentials.secret}`).toString('base64') },
  });
  if (!res.ok) throw new Error(`WooCommerce returned ${res.status}`);
  return res;
}

function sanitize(raw: unknown): WooItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid WooCommerce product');
  const x = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(x.id) || Number(x.id) <= 0 || typeof x.name !== 'string') throw new Error('Invalid WooCommerce product');
  const safePrice = (n: unknown) => priceInput(n) ? n : '';
  const string = (n: unknown) => typeof n === 'string' ? n.slice(0, 500) : '';
  return { id: Number(x.id), name: string(x.name), type: string(x.type), status: string(x.status), sku: string(x.sku),
    permalink: shopProductLink(x.permalink), price: safePrice(x.price), regularPrice: safePrice(x.regular_price),
    salePrice: safePrice(x.sale_price), modified: string(x.date_modified_gmt), createdAt: string(x.date_created_gmt || x.date_created),
    purchasable: x.purchasable === true };
}
async function fetchAll(cred: Credential) {
  const page = async (n: number) => {
    const res = await wcRequest(`/products?context=edit&orderby=id&order=asc&per_page=100&page=${n}`, cred);
    const total = Number(res.headers.get('X-WP-TotalPages') ?? 1);
    const items: unknown = await res.json();
    if (!Array.isArray(items) || !Number.isInteger(total) || total < 0 || total > 20) throw new Error('Invalid WooCommerce pagination');
    return { total, items: items.map(sanitize) };
  };
  const first = await page(1);
  const pages = await Promise.all(Array.from({ length: Math.max(0, first.total - 1) }, (_, i) => page(i + 2)));
  const items = [...first.items, ...pages.flatMap(x => x.items)];
  if (new Set(items.map(x => x.id)).size !== items.length) throw new Error('WooCommerce catalog changed during paging');
  // Some stores return trash in "any"; keep that as a historical CRM overlay, not a catalog item.
  return items.filter(p => p.status !== 'trash');
}

let inFlight: Promise<Snapshot> | null = null;
async function updateSnapshot(current: Row) {
  if (!current.credential) throw new Error('Not connected');
  const refreshStartedAt = new Date().toISOString();
  const items = await fetchAll(decrypt(current.credential));
  const { error } = await supabaseAdmin.from(TABLE).update({ snapshot: items, refreshed_at: refreshStartedAt })
    .eq('id', 1).eq('credential', current.credential)
    .or(`refreshed_at.is.null,refreshed_at.lt.${refreshStartedAt}`);
  if (error) throw new Error('Could not cache WooCommerce catalog');
  return { items, connected: true, refreshedAt: refreshStartedAt, stale: false, links: current.legacy_links };
}
async function snapshot(force = false): Promise<Snapshot> {
  const cur = await row();
  const fallback = { items: cur.snapshot, connected: !!cur.credential, refreshedAt: cur.refreshed_at, stale: !!cur.credential, links: cur.legacy_links };
  if (!cur.credential) return fallback;
  if (!force && cur.refreshed_at && Date.now() - Date.parse(cur.refreshed_at) < TTL) return { ...fallback, stale: false };
  if (!inFlight) inFlight = updateSnapshot(cur).finally(() => { inFlight = null; });
  try { return await inFlight; } catch { return fallback; }
}

export async function projectedWooProducts(base: Product[]) {
  const disabled = { connected: false, refreshedAt: null, stale: false };
  if (!process.env.WOO_CREDENTIAL_KEY) return { products: base, wooCatalog: disabled };
  try {
    const { items, links, ...meta } = await snapshot();
    return { products: mergeWooProducts(base, items, !!meta.refreshedAt, links), wooCatalog: meta };
  } catch { return { products: base, wooCatalog: disabled }; }
}

export async function handleWoo(req: VercelRequest, res: VercelResponse, view: string) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    key();
    if (view === 'woo-callback') {
      if (req.method !== 'POST') return res.status(405).end();
      const { user_id, consumer_key, consumer_secret, key_permissions } = req.body ?? {};
      if (typeof user_id !== 'string' || !/^pini_[a-f0-9]{64}$/.test(user_id) ||
          typeof consumer_key !== 'string' || !/^ck_[a-z0-9]{40}$/i.test(consumer_key) ||
          typeof consumer_secret !== 'string' || !/^cs_[a-z0-9]{40}$/i.test(consumer_secret) ||
          key_permissions !== 'read_write') return res.status(400).end();
      const cur = await row();
      const digest = hash(user_id);
      if (cur.pending_hash !== digest || !cur.pending_until || Date.parse(cur.pending_until) <= Date.now()) return res.status(403).end();
      const creds = { key: consumer_key, secret: consumer_secret };
      // Validate the key against the fixed, authorized store before saving.
      const items = await fetchAll(creds);
      const { data, error } = await supabaseAdmin.from(TABLE)
        .update({ credential: encrypt(creds), snapshot: items, refreshed_at: new Date().toISOString(), pending_hash: null, pending_until: null })
        .eq('id', 1).eq('pending_hash', digest).gt('pending_until', new Date().toISOString()).select('id').maybeSingle();
      if (error || !data) return res.status(409).end();
      return res.status(200).json({ ok: true });
    }

    if (req.method !== 'POST') return res.status(405).end();
    const user = await validateRequest(req.headers.authorization);
    if (!user) return res.status(401).json({ error: 'נדרשת התחברות ל־CRM' });
    if (user.role !== 'admin') return res.status(403).json({ error: 'הפעולה זמינה למנהל בלבד' });

    if (view === 'woo-connect') {
      const cur = await row();
      if (cur.credential) return res.status(409).json({ error: 'WooCommerce כבר מחובר' });
      const state = 'pini_' + randomBytes(32).toString('hex');
      const { error } = await supabaseAdmin.from(TABLE).update({
        pending_hash: hash(state), pending_until: new Date(Date.now() + 20 * 60_000).toISOString(),
      }).eq('id', 1).is('credential', null);
      if (error) throw new Error('Cannot start WooCommerce pairing');
      const url = new URL('/wc-auth/v1/authorize', SHOP_ORIGIN);
      url.search = new URLSearchParams({
        app_name: 'Sales CRM — קטלוג מוצרים', scope: 'read_write', user_id: state,
        return_url: CRM_ORIGIN + '/?woo=return', callback_url: CRM_ORIGIN + '/api/state?view=woo-callback',
      }).toString();
      return res.status(200).json({ url: url.href });
    }

    if (view === 'woo-product') {
      const { id, expected, name, regularPrice, salePrice } = req.body ?? {};
      if (!Number.isSafeInteger(id) || id < 1 || typeof expected !== 'string' || expected.length > 60 ||
          typeof name !== 'string' || !name.trim() || name.trim().length > 200 ||
          !priceInput(regularPrice) || !(salePrice === '' || priceInput(salePrice)) ||
          (salePrice && Number(salePrice) >= Number(regularPrice))) {
        return res.status(400).json({ error: 'בדוק את שם המוצר, המחיר ומחיר המבצע' });
      }
      const cur = await row();
      if (!cur.credential) return res.status(409).json({ error: 'WooCommerce עדיין לא מחובר' });
      const creds = decrypt(cur.credential);
      const existing = sanitize(await (await wcRequest(`/products/${id}`, creds)).json());
      if (existing.modified !== expected || existing.id !== id) return res.status(409).json({ error: 'המוצר השתנה בחנות. רענן ונסה שוב.' });
      if (existing.type !== 'simple' || existing.status === 'trash') return res.status(422).json({ error: 'מוצר זה ניתן לעריכה בחנות בלבד' });
      const saved = sanitize(await (await wcRequest(`/products/${id}`, creds, { method: 'PUT', body: JSON.stringify({
        name: name.trim(), regular_price: regularPrice, sale_price: salePrice,
      }) })).json());
      if (saved.id !== id) throw new Error('Unexpected WooCommerce response');
      // A cache failure does not turn a successful store write into a failed write.
      await supabaseAdmin.from(TABLE).update({ refreshed_at: null }).eq('id', 1).eq('credential', cur.credential);
      try { await snapshot(true); } catch { /* next view refresh retries from WooCommerce */ }
      return res.status(200).json({ item: saved });
    }
    return res.status(404).end();
  } catch {
    return res.status(502).json({ error: 'לא ניתן היה לאמת את הפעולה מול WooCommerce. בדוק את המוצר בחנות לפני ניסיון נוסף.' });
  }
}
