// העברה חד-פעמית של הנתונים מ-Supabase אל המאגר בלאוויר.
// רץ ברקע בהפעלה של השרת, רק כש-SOURCE_DB_URL מוגדר, ורק אם ההעברה עוד לא הושלמה (טבלת הסימון public._laavir_import).
// סדר: משתמשים וסיסמאות (auth) ← כל הטבלאות של ה-CRM (public, כולל מבנה, נתונים והרשאות) ← שינויי מבנה חדשים ← תיקיות וקבצים.
// לא מדפיס ערכים: רק שמות טבלאות ומספרים.
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[import]', ...a);
const APP_DIR = fileURLToPath(new URL('..', import.meta.url));

function client(url, ssl = false) {
  return new pg.Client({ connectionString: url, ssl: ssl ? { rejectUnauthorized: false } : false, connectionTimeoutMillis: 20000 });
}

async function waitFor(target, sql, what, minutes = 15) {
  for (let i = 0; i < minutes * 12; i++) {
    try { const r = await target.query(sql); if (r.rows[0]?.ok) return; } catch { /* עוד לא מוכן */ }
    await sleep(5000);
  }
  throw new Error(`${what} not ready`);
}

function run(cmd, args, env, input) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    if (input) input.pipe(p.stdin); else p.stdin.end();
    p.on('close', (code) => resolve({ code, err, stdout: p.stdout }));
    p.on('error', (e) => resolve({ code: -1, err: String(e) }));
  });
}

// pg_dump (מקור) | psql (יעד), עם ספירת שגיאות בלי להדפיס תוכן.
function dumpRestore(sourceUrl, targetUrl, dumpArgs) {
  return new Promise((resolve) => {
    const dump = spawn('pg_dump', [...dumpArgs, '--dbname', sourceUrl], { env: { ...process.env, PGSSLMODE: 'require' } });
    const psql = spawn('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=0', '--dbname', targetUrl], { env: process.env });
    let dumpErr = ''; let errors = 0; const samples = [];
    dump.stderr.on('data', (d) => { dumpErr += d.toString(); });
    psql.stderr.on('data', (d) => {
      for (const line of d.toString().split('\n')) {
        if (/ERROR:/.test(line)) { errors++; if (samples.length < 15) samples.push(line.replace(/\(.*?\)=\(.*?\)/g, '(…)').slice(0, 200)); }
      }
    });
    psql.stdout.resume();
    dump.stdout.pipe(psql.stdin);
    let done = 0; let dumpCode = 0;
    const finish = () => { if (++done === 2) resolve({ dumpCode, dumpErr: dumpErr.replace(/postgres(ql)?:\/\/\S+/g, '<url>').slice(0, 1500), errors, samples }); };
    dump.on('close', (c) => { dumpCode = c; finish(); });
    psql.on('close', finish);
  });
}

async function columns(db, schema, table) {
  const r = await db.query(
    `select column_name, is_generated, data_type from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position`,
    [schema, table],
  );
  return r.rows;
}

// העתקת טבלה לפי העמודות המשותפות למקור וליעד (גרסאות שונות של רכיב הכניסה יכולות להוסיף עמודות).
async function copyTable(source, target, schema, table) {
  const src = await columns(source, schema, table);
  const dst = await columns(target, schema, table);
  if (!src.length || !dst.length) { log(`${schema}.${table}: missing on one side, skipped`); return 0; }
  const dstNames = new Set(dst.filter((c) => c.is_generated !== 'ALWAYS').map((c) => c.column_name));
  const cols = src.filter((c) => c.is_generated !== 'ALWAYS' && dstNames.has(c.column_name)).map((c) => c.column_name);
  const list = cols.map((c) => `"${c}"`).join(', ');
  const rows = (await source.query(`select ${list} from "${schema}"."${table}"`)).rows;
  let copied = 0;
  for (const row of rows) {
    const values = cols.map((c) => row[c]);
    const params = cols.map((_, i) => `$${i + 1}`).join(', ');
    try {
      const r = await target.query(`insert into "${schema}"."${table}" (${list}) values (${params}) on conflict do nothing`, values);
      copied += r.rowCount;
    } catch (e) { log(`${schema}.${table}: a row failed (${e.code || 'error'})`); }
  }
  log(`${schema}.${table}: ${copied}/${rows.length}`);
  return copied;
}

async function copyFiles(source, sourceUrl, sourceKey, port, serviceKey) {
  const objects = (await source.query(`select o.bucket_id, o.name, b.public from storage.objects o join storage.buckets b on b.id = o.bucket_id where o.name not like '%/.emptyFolderPlaceholder'`)).rows;
  let ok = 0; let failed = 0;
  for (const o of objects) {
    const path = o.name.split('/').map(encodeURIComponent).join('/');
    const from = o.public
      ? `${sourceUrl}/storage/v1/object/public/${encodeURIComponent(o.bucket_id)}/${path}`
      : `${sourceUrl}/storage/v1/object/authenticated/${encodeURIComponent(o.bucket_id)}/${path}`;
    if (!o.public && !sourceKey) { failed++; continue; }
    try {
      const r = await fetch(from, { headers: sourceKey ? { authorization: `Bearer ${sourceKey}`, apikey: sourceKey } : {} });
      if (!r.ok) { failed++; continue; }
      const body = Buffer.from(await r.arrayBuffer());
      const up = await fetch(`http://127.0.0.1:${port}/storage/v1/object/${encodeURIComponent(o.bucket_id)}/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${serviceKey}`, apikey: serviceKey, 'x-upsert': 'true', 'content-type': r.headers.get('content-type') || 'application/octet-stream' },
        body,
      });
      if (up.ok) ok++; else failed++;
    } catch { failed++; }
  }
  log(`files: ${ok} copied, ${failed} not copied (of ${objects.length})`);
}

export async function runImport({ serviceKey, port }) {
  const sourceUrl = process.env.SOURCE_DB_URL;
  const adminUrl = process.env.DB_ADMIN_URL;
  const ownerUrl = process.env.DB_OWNER_URL || adminUrl;
  if (!sourceUrl || !adminUrl) return;

  const target = client(adminUrl);
  await target.connect();
  await waitFor(target, `select to_regclass('auth.users') is not null and to_regclass('auth.identities') is not null as ok`, 'auth');
  await waitFor(target, `select to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null as ok`, 'storage');

  // מנעול: אם יש שני עותקים של השרת באוויר (בזמן עדכון), רק אחד מעביר.
  const lock = await target.query(`select pg_try_advisory_lock(735001) as ok`);
  if (!lock.rows[0].ok) { log('another copy is importing'); await target.end(); return; }
  try {
    await target.query(`create table if not exists public._laavir_import (id int primary key, done_at timestamptz not null default now(), summary text)`);
    const done = await target.query(`select 1 from public._laavir_import where id = 1`);
    if (done.rowCount) { log('already imported, nothing to do'); return; }

    log('starting');
    const source = client(sourceUrl, true);
    await source.connect();

    // 1. משתמשים: חשבונות, סיסמאות (מוצפנות) וחיבורים.
    for (const t of ['users', 'identities']) await copyTable(source, target, 'auth', t);

    // 2. כל הטבלאות של ה-CRM: מבנה, נתונים, מדיניות גישה והרשאות.
    const r = await dumpRestore(sourceUrl, ownerUrl, ['--schema=public', '--no-owner', '--no-publications', '--no-subscriptions', '--exclude-table=public._laavir_import']);
    log(`public schema: dump exit ${r.dumpCode}, ${r.errors} statement errors`);
    if (r.dumpCode !== 0) log('pg_dump said:', r.dumpErr);
    for (const s of r.samples) log('  ', s);

    // 3. שינויי מבנה שעוד לא הורצו ב-Supabase (פגישות, דיוור). בטוחים להרצה חוזרת.
    const migDir = join(APP_DIR, 'migrations');
    if (existsSync(migDir)) {
      for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
        const res = await run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--dbname', ownerUrl, '-f', join(migDir, f)]);
        log(`migration ${f}: ${res.code === 0 ? 'ok' : 'failed'}`);
      }
    }

    // 4. תיקיות הקבצים (הגדרות) והקבצים עצמם.
    await copyTable(source, target, 'storage', 'buckets');
    await copyFiles(source, process.env.SOURCE_SUPABASE_URL, process.env.SOURCE_SERVICE_KEY, port, serviceKey);

    // 5. ספירה לבדיקה: כמה שורות בכל טבלה, במקור וביעד.
    const tables = (await source.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((x) => x.tablename);
    const lines = [];
    for (const t of tables) {
      const a = (await source.query(`select count(*)::int n from public."${t}"`)).rows[0].n;
      let b = -1; try { b = (await target.query(`select count(*)::int n from public."${t}"`)).rows[0].n; } catch { /* חסרה */ }
      lines.push(`${t}: ${b}/${a}`);
    }
    for (const l of lines) log('count', l);
    await source.end();

    await target.query(`insert into public._laavir_import (id, summary) values (1, $1) on conflict do nothing`, [lines.join('; ')]);
    await target.query(`revoke all on public._laavir_import from anon, authenticated`);
    log('done');
  } finally {
    await target.query(`select pg_advisory_unlock(735001)`).catch(() => {});
    await target.end().catch(() => {});
  }
}
