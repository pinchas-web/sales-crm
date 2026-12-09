// השרת של ה-CRM בלאוויר.
// 1. מגיש את האתר (dist) ואת ה-API (dist-api), במקום Vercel.
// 2. מעביר את /auth/v1, /rest/v1 ו-/storage/v1 לרכיבי הכניסה, המאגר והקבצים שרצים לידו (במקום Supabase).
// 3. מריץ פעם ביום את תזכורות הפגישות (במקום Vercel Cron).
// 4. בפעם הראשונה בלבד: מעתיק את הנתונים מ-Supabase (import.mjs).
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, normalize, extname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { supabaseKeys } from './jwt.mjs';

const PORT = Number(process.env.PORT || 3000);
const APP_DIR = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(APP_DIR, 'dist');
const API = join(APP_DIR, 'dist-api');
const keys = supabaseKeys(process.env.JWT_SECRET);

// ה-API של ה-CRM מדבר עם "Supabase" דרך השרת הזה עצמו, עם מפתח השירות.
process.env.SUPABASE_URL = `http://127.0.0.1:${PORT}`;
process.env.SUPABASE_SERVICE_ROLE_KEY = keys.service;
process.env.APP_URL ||= process.env.PUBLIC_URL || '';

const UPSTREAMS = [
  ['/auth/v1', process.env.AUTH_URL || 'http://auth:9999'],
  ['/rest/v1', process.env.REST_URL || 'http://rest:3000'],
  ['/storage/v1', process.env.STORAGE_URL || 'http://storage:5000'],
];

const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.webmanifest': 'application/manifest+json',
  '.mjs.map': 'application/json', '.map': 'application/json', '.wasm': 'application/wasm', '.pdf': 'application/pdf',
};

// ── העברה לרכיבים (כמו Kong ב-Supabase: מורידים את הקידומת) ──
function proxy(req, res, prefix, target) {
  const url = new URL(target);
  const path = req.url.slice(prefix.length) || '/';
  const headers = { ...req.headers, host: url.host };
  headers['x-forwarded-host'] = req.headers['x-forwarded-host'] || req.headers.host || '';
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'https';
  headers['x-forwarded-prefix'] = prefix;
  const up = http.request({ hostname: url.hostname, port: url.port, method: req.method, path: path.startsWith('/') ? path : `/${path}`, headers }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'application/json' }); } res.end('{"error":"upstream unavailable"}'); });
  req.pipe(up);
}

// ── ה-API בצורה של Vercel (req.query, req.body, res.status().json()) ──
const require = createRequire(import.meta.url);
const handlers = new Map();
function loadHandler(route) {
  if (handlers.has(route)) return handlers.get(route);
  const candidates = [join(API, `${route}.cjs`), join(API, route, 'index.cjs')];
  const file = candidates.find((f) => existsSync(f) && normalize(f).startsWith(normalize(API)));
  const mod = file ? require(file) : null;
  const fn = mod ? (mod.default?.default ?? mod.default ?? mod) : null;
  handlers.set(route, typeof fn === 'function' ? fn : null);
  return handlers.get(route);
}

function readBody(req, limit = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseBody(buf, type = '') {
  if (!buf.length) return undefined;
  if (type.includes('application/json')) { try { return JSON.parse(buf.toString('utf8')); } catch { return buf.toString('utf8'); } }
  if (type.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(buf.toString('utf8')));
  if (type.startsWith('text/')) return buf.toString('utf8');
  return buf;
}

async function handleApi(req, res, url) {
  const route = url.pathname.replace(/^\/api\//, '').replace(/\/+$/, '');
  if (!/^[a-z0-9\-/]+$/i.test(route)) { res.writeHead(404).end(); return; }
  const fn = loadHandler(route);
  if (!fn) { res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}'); return; }

  const query = {};
  for (const [k, v] of url.searchParams) query[k] = k in query ? [].concat(query[k], v) : v;
  req.query = query;
  req.cookies = Object.fromEntries((req.headers.cookie || '').split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  try { req.body = parseBody(await readBody(req), req.headers['content-type'] || ''); }
  catch (e) { res.writeHead(e.status || 400).end(); return; }

  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => { if (!res.getHeader('content-type')) res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(obj)); return res; };
  res.send = (body) => {
    if (body === undefined || body === null) { res.end(); return res; }
    if (Buffer.isBuffer(body) || typeof body === 'string') { if (!res.getHeader('content-type')) res.setHeader('content-type', typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/octet-stream'); res.end(body); return res; }
    return res.json(body);
  };
  res.redirect = (a, b) => { const [code, loc] = typeof a === 'number' ? [a, b] : [307, a]; res.writeHead(code, { location: loc }).end(); return res; };

  try { await fn(req, res); }
  catch (e) { console.error('[api]', route, e?.message || e); if (!res.headersSent) res.status(500).json({ error: 'server_error' }); else res.end(); }
}

// ── קבצים סטטיים + ניתוב של האפליקציה (כמו rewrites ב-vercel.json) ──
function serveFile(res, file, extraHeaders = {}) {
  const type = TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
  const immutable = file.includes(`${join(DIST, 'assets')}`);
  res.writeHead(200, { 'content-type': type, 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', ...extraHeaders });
  createReadStream(file).pipe(res);
}

function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
  const file = normalize(join(DIST, pathname));
  const extra = pathname.startsWith('/q/') ? { 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' } : {};
  if (file.startsWith(normalize(DIST)) && existsSync(file) && statSync(file).isFile()) return serveFile(res, file, extra);
  return serveFile(res, join(DIST, 'index.html'), extra);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'); return; }

  for (const [prefix, target] of UPSTREAMS) {
    if (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)) return proxy(req, res, prefix, target);
  }

  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);

  if (url.pathname === '/runtime-env.js') {
    // כתובת המאגר והמפתח הציבורי (anon) לדפדפן. המפתח הזה ציבורי מטבעו, כמו ב-Supabase.
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' });
    res.end(`window.__CRM_ENV=${JSON.stringify({ supabaseUrl: `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers['x-forwarded-host'] || req.headers.host}`, supabaseAnonKey: keys.anon })};`);
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname.startsWith('/api/questionnaires')) { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Robots-Tag', 'noindex'); }
    return handleApi(req, res, url);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  return serveStatic(req, res, url);
});

server.listen(PORT, () => console.log(`CRM server on :${PORT}`));

// ── תזכורות הפגישות: כל יום ב-15:00 UTC (כמו ה-Cron ב-Vercel) ──
let lastReminderDay = '';
setInterval(async () => {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (now.getUTCHours() !== 15 || lastReminderDay === day || !process.env.CRON_SECRET) return;
  lastReminderDay = day;
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/state?route=meeting-reminders`, { method: 'POST', headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
    console.log('[cron] meeting reminders:', r.status);
  } catch (e) { console.error('[cron] meeting reminders failed:', e?.message); }
}, 60_000);

// ── העברת הנתונים מ-Supabase: רק אם הוגדר מקור, ורק פעם אחת ──
if (process.env.SOURCE_DB_URL) {
  import('./import.mjs').then((m) => m.runImport({ serviceKey: keys.service, port: PORT })).catch((e) => console.error('[import] failed:', e?.message));
}
