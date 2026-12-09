/**
 * מסד נתונים מדומה בזיכרון — מספיק כדי להריץ את קוד השרת האמיתי (api/*) בבדיקות.
 * תומך רק בחלק של ה-API של supabase-js שהשרת שלנו משתמש בו.
 */
type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

export class FakeDb {
  tables = new Map<string, Row[]>();
  uploads: string[] = [];

  reset(seed: Record<string, Row[]>) {
    this.tables = new Map(Object.entries(seed).map(([k, rows]) => [k, rows.map(r => structuredClone(r))]));
    this.uploads = [];
  }

  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }

  from(table: string) {
    return new Query(this, table);
  }

  /** קבצים בזיכרון (דליים פרטיים: הסכמים, שאלונים) */
  files = new Map<string, Buffer>();
  storage = {
    getBucket: async (name: string) => ({ data: { name }, error: null }),
    createBucket: async () => ({ data: {}, error: null }),
    from: (bucket: string) => ({
      upload: async (path: string, body: Buffer | string) => { this.files.set(`${bucket}/${path}`, Buffer.from(body)); return { data: { path }, error: null }; },
      download: async (path: string) => {
        const f = this.files.get(`${bucket}/${path}`);
        return f ? { data: new Blob([new Uint8Array(f)]), error: null } : { data: null, error: { message: 'not found' } };
      },
      list: async (folder: string) => ({
        data: [...this.files.keys()].filter(k => k.startsWith(`${bucket}/${folder}/`)).map(k => ({ name: k.slice(bucket.length + folder.length + 2) })),
        error: null,
      }),
      remove: async (paths: string[]) => { paths.forEach(p => this.files.delete(`${bucket}/${p}`)); return { data: [], error: null }; },
      createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://fake/signed/${bucket}/${path}` }, error: null }),
      createSignedUploadUrl: async (path: string) => {
        this.uploads.push(`${bucket}/${path}`);
        return { data: { signedUrl: `https://fake/${path}`, token: 'tok', path }, error: null };
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://fake/public/${bucket}/${path}` } }),
    }),
  };
}

class Query implements PromiseLike<{ data: unknown; error: unknown }> {
  private filters: Filter[] = [];
  private op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  private payload: Row | Row[] | null = null;
  private mode: 'many' | 'single' | 'maybe' = 'many';
  private sortBy: { col: string; asc: boolean } | null = null;
  private returning = false;
  private window: { from: number; to: number } | null = null;
  private max: number | null = null;
  private conflictKey = 'id';
  private ignoreDup = false;

  constructor(private db: FakeDb, private table: string) {}

  /** select אחרי update/insert = להחזיר את השורות שהשתנו */
  select() { if (this.op !== 'select') this.returning = true; return this; }
  range(from: number, to: number) { this.window = { from, to }; return this; }
  limit(n: number) { this.max = n; return this; }
  eq(col: string, v: unknown)      { this.filters.push(r => r[col] === v); return this; }
  neq(col: string, v: unknown)     { this.filters.push(r => r[col] !== v); return this; }
  in(col: string, vs: unknown[])   { this.filters.push(r => vs.includes(r[col])); return this; }
  ilike(col: string, v: string)    { this.filters.push(r => String(r[col] ?? '').toLowerCase() === v.toLowerCase()); return this; }
  /** רק הצורה שהשרת משתמש בה: "col.is.null,col.eq.value,..." */
  or(expr: string) {
    const parts = expr.split(',').map(p => {
      const [col, op, ...rest] = p.split('.');
      const val = rest.join('.');
      return (r: Row) => op === 'is' ? r[col] == null : r[col] === val;
    });
    this.filters.push(r => parts.some(f => f(r)));
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) { this.sortBy = { col, asc: opts?.ascending !== false }; return this; }
  single()      { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  insert(rows: Row | Row[]) { this.op = 'insert'; this.payload = rows; return this; }
  upsert(rows: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.op = 'upsert'; this.payload = rows;
    this.conflictKey = opts?.onConflict ?? 'id'; this.ignoreDup = !!opts?.ignoreDuplicates;
    return this;
  }
  update(patch: Row)        { this.op = 'update'; this.payload = patch; return this; }
  delete()                  { this.op = 'delete'; return this; }

  private match(r: Row) { return this.filters.every(f => f(r)); }

  private run(): { data: unknown; error: unknown } {
    const rows = this.db.rows(this.table);
    if (this.op === 'insert' || this.op === 'upsert') {
      const list = Array.isArray(this.payload) ? this.payload : [this.payload as Row];
      for (const r of list) {
        const key = this.conflictKey;
        const i = rows.findIndex(x => x[key] === r[key]);
        if (i >= 0 && this.op === 'upsert') { if (!this.ignoreDup) rows[i] = { ...rows[i], ...structuredClone(r) }; }
        else if (i >= 0) return { data: null, error: { message: 'duplicate key' } };
        else rows.push(structuredClone(r));
      }
      return { data: null, error: null };
    }
    if (this.op === 'update') {
      const changed: Row[] = [];
      rows.forEach((r, i) => { if (this.match(r)) { rows[i] = { ...r, ...structuredClone(this.payload as Row) }; changed.push(structuredClone(rows[i])); } });
      return { data: this.returning ? changed : null, error: null };
    }
    if (this.op === 'delete') {
      const keep = rows.filter(r => !this.match(r));
      rows.length = 0; rows.push(...keep);
      return { data: null, error: null };
    }
    let out = rows.filter(r => this.match(r)).map(r => structuredClone(r));
    if (this.sortBy) {
      const { col, asc } = this.sortBy;
      out = out.sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1));
    }
    if (this.window) out = out.slice(this.window.from, this.window.to + 1);
    if (this.max !== null) out = out.slice(0, this.max);
    if (this.mode === 'single') {
      return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'not found' } };
    }
    if (this.mode === 'maybe') return { data: out[0] ?? null, error: null };
    return { data: out, error: null };
  }

  then<A = { data: unknown; error: unknown }, B = never>(
    ok?: ((v: { data: unknown; error: unknown }) => A | PromiseLike<A>) | null,
    fail?: ((e: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve().then(() => this.run()).then(ok, fail);
  }
}

/** תשובת HTTP מדומה בסגנון VercelResponse */
export function fakeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) { res.statusCode = code; return res; },
    json(body: unknown) { res.body = body; return res; },
    send(body: unknown) { res.body = body; return res; },
    setHeader(k: string, v: string) { res.headers[k.toLowerCase()] = v; return res; },
  };
  return res;
}
