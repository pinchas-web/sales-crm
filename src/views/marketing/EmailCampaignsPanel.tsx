/**
 * דיוור במייל — רשימת דיוורים, עורך עם תצוגה מקדימה, שליחת בדיקה, שליחה לרשימה (מנהל בלבד),
 * דוח תוצאות, וייבוא רשימת תפוצה / רשימת הסרה.
 * השרת: api/_lib/emailHandler.ts. התבנית משותפת לשרת ולמסך: api/_lib/emailTemplate.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppState } from '../../types';
import { emailApi, type CampaignStats, type EmailCampaign, type EmailConfig } from '../../api';
import { EMPTY_AUDIENCE, legalSubject, renderEmail, type Audience } from '../../../api/_lib/emailTemplate';

type View = { kind: 'list' } | { kind: 'edit'; id?: string } | { kind: 'report'; id: string } | { kind: 'lists' };

const STATUS_LABEL: Record<EmailCampaign['status'], { label: string; cls: string }> = {
  draft:   { label: 'טיוטה',   cls: 'bg-gray-100 text-gray-600' },
  sending: { label: 'בשליחה',  cls: 'bg-amber-100 text-amber-800' },
  paused:  { label: 'מושהה',   cls: 'bg-orange-100 text-orange-800' },
  sent:    { label: 'נשלח',    cls: 'bg-green-100 text-green-800' },
};

const STARTER_BODY = `היי {{שם}},

כאן כותבים את התוכן. שורה ריקה = פסקה חדשה.

**ככה מדגישים**, וככה מוסיפים [קישור](https://pinchashorvitz.co.il).

[[טקסט הכפתור | https://pinchashorvitz.co.il]]

שלך,
פנחס`;

const fmtDate = (s?: string | null) => (s ? new Date(s).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');

const inputCls = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-300';
const btn = 'px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
const btnPrimary = `${btn} bg-purple-600 text-white hover:bg-purple-700`;
const btnGhost = `${btn} bg-white border border-gray-200 text-gray-700 hover:bg-gray-50`;

interface Props { state: AppState }

export default function EmailCampaignsPanel({ state }: Props) {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [config, setConfig] = useState<EmailConfig | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    emailApi.config().then(setConfig).catch(e => setError(e.message));
  }, []);

  return (
    <div className="max-w-6xl mx-auto space-y-4" dir="rtl">
      {config && !config.configured && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <b>החיבור ל-Amazon עוד לא הוגדר.</b> אפשר כבר לכתוב טיוטות ולבדוק קהלים. שליחה (גם בדיקה) תיפתח אחרי ההגדרה. ההוראות: <code dir="ltr">docs/email/README.md</code>
        </div>
      )}
      {config?.configured && !config.hasContact && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          חסרים פרטי השולח לתחתית המייל (<code dir="ltr">MARKETING_SENDER_CONTACT</code>). החוק מחייב שם וכתובת או טלפון של השולח.
        </div>
      )}
      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      {view.kind === 'list' && <CampaignList config={config} onOpen={setView} />}
      {view.kind === 'list' && config?.canSend && config.webhookUrl && (
        <details className="rounded-xl border border-gray-200 bg-white p-3 text-sm">
          <summary className="cursor-pointer text-gray-600">הגדרות חיבור ל-Amazon</summary>
          <div className="mt-2 space-y-2 text-xs text-gray-600">
            <div>שולח: <b dir="ltr">{config.fromName} &lt;{config.fromEmail || 'לא הוגדר'}&gt;</b></div>
            <div>מדידת פתיחות והקלקות: {config.tracking ? 'פעילה' : 'לא מחוברת (SES_CONFIGURATION_SET)'}</div>
            <div>כתובת ה-webhook ל-Amazon SNS (שלב 6 בהוראות). לא לשתף:</div>
            <div className="flex gap-2">
              <input readOnly dir="ltr" className={`${inputCls} text-xs`} value={config.webhookUrl} onFocus={e => e.target.select()} />
              <button className={btnGhost} onClick={() => navigator.clipboard?.writeText(config.webhookUrl ?? '')}>העתקה</button>
            </div>
          </div>
        </details>
      )}
      {view.kind === 'edit' && <CampaignEditor state={state} config={config} id={view.id} onDone={setView} />}
      {view.kind === 'report' && config && <CampaignReport config={config} id={view.id} onBack={() => setView({ kind: 'list' })} />}
      {view.kind === 'lists' && <ListsPanel onBack={() => setView({ kind: 'list' })} />}
    </div>
  );
}

// ─── רשימת דיוורים ───────────────────────────────────────────────────────────

function CampaignList({ config, onOpen }: { config: EmailConfig | null; onOpen: (v: View) => void }) {
  const [items, setItems] = useState<EmailCampaign[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    emailApi.list().then(setItems).catch(e => setError(e.message));
  }, []);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="text-base font-bold text-gray-800">📧 דיוורים</h3>
        <div className="flex gap-2">
          {config?.canSend && <button className={btnGhost} onClick={() => onOpen({ kind: 'lists' })}>רשימות והסרות</button>}
          <button className={btnPrimary} onClick={() => onOpen({ kind: 'edit' })}>+ דיוור חדש</button>
        </div>
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {!items && !error && <p className="text-sm text-gray-500">טוען…</p>}
      {items?.length === 0 && (
        <div className="rounded-xl border border-dashed border-gray-300 p-8 text-center text-gray-500 text-sm">
          עוד אין דיוורים. מתחילים ב"דיוור חדש".
        </div>
      )}
      {!!items?.length && (
        <div className="bg-white rounded-xl border border-gray-200 divide-y">
          {items.map(c => (
            <button
              key={c.id}
              onClick={() => onOpen(c.status === 'draft' ? { kind: 'edit', id: c.id } : { kind: 'report', id: c.id })}
              className="w-full text-right p-3 hover:bg-gray-50 flex items-center gap-3"
            >
              <span className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${STATUS_LABEL[c.status].cls}`}>{STATUS_LABEL[c.status].label}</span>
              <span className="flex-1 min-w-0">
                <span className="block font-medium text-gray-800 truncate">{c.name || c.subject || 'ללא שם'}</span>
                <span className="block text-xs text-gray-500 truncate">{c.subject}</span>
              </span>
              <span className="text-xs text-gray-500 shrink-0 text-left">
                {c.status !== 'draft' && <span className="block">{c.total} נמענים</span>}
                <span className="block">{fmtDate(c.started_at ?? c.created_at)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── עורך ────────────────────────────────────────────────────────────────────

function CampaignEditor({ state, config, id, onDone }: { state: AppState; config: EmailConfig | null; id?: string; onDone: (v: View) => void }) {
  const me = state.users.find(u => u.id === state.currentUserId);
  const [c, setC] = useState<Partial<EmailCampaign>>({ name: '', subject: '', preheader: '', body: STARTER_BODY, audience: { ...EMPTY_AUDIENCE } });
  const [loading, setLoading] = useState(!!id);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [aud, setAud] = useState<{ count: number; suppressedCount: number; invalidCount: number; sample: { email: string; name: string }[] } | null>(null);
  const [testTo, setTestTo] = useState(me?.email ?? '');
  const [testing, setTesting] = useState(false);
  const [testedOk, setTestedOk] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!id) return;
    emailApi.get(id).then(r => { setC(r.campaign); setLoading(false); }).catch(e => { setMsg({ kind: 'err', text: e.message }); setLoading(false); });
  }, [id]);

  const audience = (c.audience ?? EMPTY_AUDIENCE) as Audience;
  const audienceKey = JSON.stringify(audience);
  useEffect(() => {
    if (loading) return;
    setAud(null);
    const t = setTimeout(() => {
      emailApi.audience(JSON.parse(audienceKey)).then(setAud).catch(e => setMsg({ kind: 'err', text: e.message }));
    }, 400);
    return () => clearTimeout(t);
  }, [audienceKey, loading]);

  const set = (patch: Partial<EmailCampaign>) => { setC(prev => ({ ...prev, ...patch })); setTestedOk(false); };
  const setAudience = (patch: Partial<Audience>) => set({ audience: { ...audience, ...patch } });
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter(x => x !== v) : [...list, v]);

  const preview = useMemo(() => renderEmail({
    subject: c.subject ?? '', preheader: c.preheader ?? '', body: c.body ?? '',
    name: me?.name ?? 'דנה', unsubscribeUrl: '#', logoUrl: `${window.location.origin}/contract/logo-crop.jpg`,
    footer: { senderName: config?.fromName || 'פנחס הורביץ', senderContact: config?.hasContact ? '(פרטי השולח)' : '' },
  }), [c.subject, c.preheader, c.body, me?.name, config?.fromName, config?.hasContact]);

  async function save(): Promise<EmailCampaign | null> {
    setSaving(true);
    setMsg(null);
    try {
      const saved = await emailApi.save(c);
      setC(saved);
      setMsg({ kind: 'ok', text: 'נשמר' });
      return saved;
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function sendTest() {
    setTesting(true);
    setMsg(null);
    try {
      const to = testTo.split(/[,\s]+/).filter(Boolean);
      const r = await emailApi.test({ to, subject: c.subject ?? '', preheader: c.preheader ?? '', body: c.body ?? '', testName: me?.name });
      setTestedOk(true);
      setMsg({ kind: 'ok', text: `מייל בדיקה נשלח אל ${r.to.join(', ')}. כדאי לפתוח אותו גם בטלפון.` });
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  }

  async function startSending() {
    const saved = await save();
    if (!saved || !aud) return;
    try {
      await emailApi.start(saved.id, aud.count);
      onDone({ kind: 'report', id: saved.id });
    } catch (e) {
      const err = e as Error & { count?: number };
      setConfirming(false);
      setMsg({ kind: 'err', text: err.message });
      if (typeof err.count === 'number') emailApi.audience(audience).then(setAud);
    }
  }

  async function remove() {
    if (!c.id || !confirm('למחוק את הטיוטה?')) return;
    await emailApi.remove(c.id).catch(e => setMsg({ kind: 'err', text: e.message }));
    onDone({ kind: 'list' });
  }

  function insert(snippet: string) {
    const el = bodyRef.current;
    const body = c.body ?? '';
    const at = el ? el.selectionStart : body.length;
    set({ body: body.slice(0, at) + snippet + body.slice(at) });
    setTimeout(() => el?.focus(), 0);
  }

  if (loading) return <p className="text-sm text-gray-500">טוען…</p>;

  const ready = !!(c.subject?.trim() && c.body?.trim());

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <button className="text-sm text-gray-500 hover:text-gray-800" onClick={() => onDone({ kind: 'list' })}>→ חזרה לדיוורים</button>
        <div className="flex gap-2">
          {c.id && <button className={`${btn} text-red-600 hover:bg-red-50`} onClick={remove}>מחיקה</button>}
          <button className={btnGhost} disabled={saving} onClick={save}>{saving ? 'שומר…' : 'שמירת טיוטה'}</button>
        </div>
      </div>

      {msg && <div className={`rounded-lg p-2.5 text-sm ${msg.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>{msg.text}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* עריכה */}
        <div className="space-y-3">
          <Card title="1. התוכן">
            <Field label="שם פנימי (רק לנו)">
              <input className={inputCls} value={c.name ?? ''} onChange={e => set({ name: e.target.value })} placeholder="למשל: הזמנה לסדנה, נובמבר" />
            </Field>
            <Field label="נושא המייל" hint={c.subject ? `יופיע כך: ${legalSubject(c.subject)}` : 'המילה "פרסומת" תתווסף לבד בהתחלה. החוק מחייב.'}>
              <input className={inputCls} value={c.subject ?? ''} onChange={e => set({ subject: e.target.value })} maxLength={200} />
            </Field>
            <Field label="שורת תקציר (מופיעה בתיבת הדואר ליד הנושא)">
              <input className={inputCls} value={c.preheader ?? ''} onChange={e => set({ preheader: e.target.value })} maxLength={200} />
            </Field>
            <Field label="תוכן">
              <div className="flex gap-1 flex-wrap mb-1.5">
                {[
                  ['{{שם}}', 'שם פרטי'], ['**טקסט**', 'הדגשה'], ['# כותרת\n\n', 'כותרת'],
                  ['[טקסט](https://)', 'קישור'], ['\n\n[[טקסט הכפתור | https://]]\n\n', 'כפתור'],
                ].map(([snip, label]) => (
                  <button key={label} type="button" onClick={() => insert(snip)} className="text-xs px-2 py-1 rounded-md bg-gray-100 hover:bg-gray-200 text-gray-700">{label}</button>
                ))}
              </div>
              <textarea ref={bodyRef} className={`${inputCls} leading-relaxed`} style={{ unicodeBidi: 'plaintext' }} rows={14} value={c.body ?? ''} onChange={e => set({ body: e.target.value })} />
            </Field>
          </Card>

          <Card title="2. למי שולחים">
            <div className="space-y-2 text-sm">
              <Check checked={audience.clients} onChange={v => setAudience({ clients: v })} label="לקוחות (מי שסגר עסקה)" />
              <Check checked={audience.leads} onChange={v => setAudience({ leads: v })} label="לידים שעוד לא לקוחות" />
              <Check checked={audience.subscribers} onChange={v => setAudience({ subscribers: v })} label="רשימת התפוצה המיובאת" />
            </div>
            {audience.leads && (
              <p className="text-xs text-amber-800 bg-amber-50 rounded-md p-2 mt-2">
                ללידים מותר לשלוח רק אם הסכימו לקבל דיוור (למשל סימנו את זה בטופס). בדקו לפני שליחה.
              </p>
            )}
            {(audience.clients || audience.leads) && state.products.length > 0 && (
              <Field label={audience.clients ? 'רק מי שקנה / התעניין במוצרים (ריק = כולם)' : 'רק מי שהתעניין במוצרים (ריק = כולם)'}>
                <Chips options={state.products.map(p => ({ id: p.id, label: p.name }))} selected={audience.productIds} onToggle={v => setAudience({ productIds: toggle(audience.productIds, v) })} />
              </Field>
            )}
            {audience.leads && (
              <Field label="רק לידים בסטטוסים (ריק = כולם)">
                <Chips options={state.statuses.map(s => ({ id: s.id, label: s.label }))} selected={audience.leadStatuses} onToggle={v => setAudience({ leadStatuses: toggle(audience.leadStatuses, v) })} />
              </Field>
            )}
            <div className="mt-3 rounded-lg bg-purple-50 p-3 text-sm">
              {!aud ? <span className="text-gray-500">סופר…</span> : (
                <>
                  <b className="text-purple-800 text-lg">{aud.count}</b> <span className="text-purple-800">נמענים</span>
                  {(aud.suppressedCount > 0 || aud.invalidCount > 0) && (
                    <span className="text-gray-600 text-xs block mt-1">
                      {aud.suppressedCount > 0 && <>לא כולל {aud.suppressedCount} שהוסרו מהרשימה. </>}
                      {aud.invalidCount > 0 && <>{aud.invalidCount} כתובות לא תקינות דולגו.</>}
                    </span>
                  )}
                  {aud.sample.length > 0 && (
                    <span className="text-gray-500 text-xs block mt-1" dir="ltr">{aud.sample.map(s => s.email).join(' · ')}{aud.count > aud.sample.length ? ' …' : ''}</span>
                  )}
                </>
              )}
            </div>
          </Card>

          <Card title="3. בדיקה ושליחה">
            <Field label="שליחת מייל בדיקה אל (עד 5 כתובות)">
              <div className="flex gap-2">
                <input className={inputCls} dir="ltr" value={testTo} onChange={e => setTestTo(e.target.value)} />
                <button className={btnGhost} disabled={!config?.configured || testing || !ready} onClick={sendTest}>{testing ? 'שולח…' : 'שלח בדיקה'}</button>
              </div>
            </Field>
            {config?.canSend ? (
              <button
                className={`${btnPrimary} w-full mt-2`}
                disabled={!config.configured || !ready || !aud?.count}
                onClick={() => setConfirming(true)}
              >
                שליחה ל-{aud?.count ?? '…'} נמענים
              </button>
            ) : (
              <p className="text-xs text-gray-500 mt-2">שליחה לרשימה — מנהל בלבד. שמרו את הטיוטה, ופנחס ישלח.</p>
            )}
          </Card>
        </div>

        {/* תצוגה מקדימה */}
        <div className="lg:sticky lg:top-2 self-start">
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-3 py-2 border-b text-xs text-gray-500 space-y-0.5">
              <div><b className="text-gray-700">{config?.fromName || 'פנחס הורביץ'}</b> <span dir="ltr">{config?.fromEmail ? `<${config.fromEmail}>` : ''}</span></div>
              <div className="text-gray-800 font-medium">{c.subject ? legalSubject(c.subject) : 'נושא המייל'}</div>
              <div className="truncate">{c.preheader}</div>
            </div>
            <iframe title="תצוגה מקדימה" srcDoc={preview} className="w-full h-[640px] border-0" sandbox="allow-same-origin" />
          </div>
        </div>
      </div>

      {confirming && aud && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={() => setConfirming(false)}>
          <div className="bg-white rounded-2xl p-5 max-w-md w-full space-y-3" onClick={e => e.stopPropagation()} dir="rtl">
            <h3 className="font-bold text-lg">לשלוח עכשיו?</h3>
            <p className="text-sm text-gray-700">
              <b>{legalSubject(c.subject ?? '')}</b><br />
              יישלח אל <b>{aud.count}</b> נמענים. אחרי שהשליחה מתחילה אי אפשר לערוך או לבטל מיילים שכבר יצאו (אפשר להשהות).
            </p>
            {!testedOk && <p className="text-sm text-amber-800 bg-amber-50 rounded-md p-2">עוד לא נשלח מייל בדיקה אחרי השינוי האחרון. מומלץ לשלוח בדיקה קודם.</p>}
            <p className="text-xs text-gray-500">צריך להשאיר את המסך פתוח בזמן השליחה (כדקה לכל 500 נמענים). אם נסגר, ממשיכים מהדוח.</p>
            <div className="flex gap-2 justify-end">
              <button className={btnGhost} onClick={() => setConfirming(false)}>ביטול</button>
              <button className={btnPrimary} disabled={saving} onClick={startSending}>כן, לשלוח ל-{aud.count}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── דוח ושליחה במנות ────────────────────────────────────────────────────────

function CampaignReport({ config, id, onBack }: { config: EmailConfig | null; id: string; onBack: () => void }) {
  const [c, setC] = useState<EmailCampaign | null>(null);
  const [stats, setStats] = useState<CampaignStats | null>(null);
  const [failures, setFailures] = useState<{ email: string; status: string; error: string }[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const stopRef = useRef(false);
  const runningRef = useRef(false);

  const load = useCallback(async () => {
    const r = await emailApi.get(id);
    setC(r.campaign);
    setStats(r.stats);
    setFailures(r.failures);
    return r.campaign;
  }, [id]);

  const run = useCallback(async () => {
    if (!config?.canSend || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setError('');
    stopRef.current = false;
    try {
      for (;;) {
        if (stopRef.current) break;
        const r = await emailApi.batch(id);
        setStats(r.stats);
        setC(prev => (prev ? { ...prev, status: r.status } : prev));
        if (r.status !== 'sending') break;
      }
      await load();
    } catch (e) {
      setError(`${(e as Error).message} — אפשר ללחוץ "המשך שליחה".`);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, [config?.canSend, id, load]);

  useEffect(() => {
    load().then(camp => { if (camp.status === 'sending') run(); }).catch(e => setError(e.message));
    return () => { stopRef.current = true; };
  }, [load, run]);

  async function pause() {
    stopRef.current = true;
    await emailApi.pause(id).catch(e => setError(e.message));
    await load();
  }

  async function resume() {
    await emailApi.resume(id).catch(e => setError(e.message));
    await load();
    run();
  }

  if (!c) return <p className="text-sm text-gray-500">{error || 'טוען…'}</p>;
  const s = stats;
  const done = s ? s.sent + s.failed + s.uncertain : 0;

  return (
    <div className="space-y-3">
      <button className="text-sm text-gray-500 hover:text-gray-800" onClick={onBack}>→ חזרה לדיוורים</button>
      <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-1">
        <div className="flex items-center gap-2">
          <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_LABEL[c.status].cls}`}>{STATUS_LABEL[c.status].label}</span>
          <h3 className="font-bold text-gray-800">{c.name || c.subject}</h3>
        </div>
        <p className="text-sm text-gray-600">{legalSubject(c.subject)}</p>
        <p className="text-xs text-gray-500">התחיל {fmtDate(c.started_at)}{c.finished_at ? ` · הסתיים ${fmtDate(c.finished_at)}` : ''}</p>
      </div>

      {error && <div className="rounded-lg p-2.5 text-sm bg-red-50 text-red-800">{error}</div>}

      {s && (c.status === 'sending' || c.status === 'paused') && (
        <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-2">
          <div className="flex justify-between text-sm"><span>נשלחו {done} מתוך {s.total}</span><span>{pct(done, s.total)}</span></div>
          <div className="h-3 bg-gray-100 rounded-full overflow-hidden"><div className="h-full bg-purple-500 transition-all" style={{ width: pct(done, s.total) === '–' ? '0%' : pct(done, s.total) }} /></div>
          {config?.canSend && (
            <div className="flex gap-2 pt-1">
              {c.status === 'sending' && running && <button className={btnGhost} onClick={pause}>השהיה</button>}
              {c.status === 'sending' && !running && <button className={btnPrimary} onClick={run}>המשך שליחה</button>}
              {c.status === 'paused' && <button className={btnPrimary} onClick={resume}>המשך שליחה</button>}
            </div>
          )}
          {running && <p className="text-xs text-gray-500">שולח… השאירו את המסך פתוח.</p>}
          {c.status === 'paused' && <p className="text-xs text-amber-800">הדיוור מושהה. אם זה קרה לבד, Amazon כנראה הגבילה את קצב השליחה. מחכים כמה דקות וממשיכים.</p>}
        </div>
      )}

      {s && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="נשלחו" value={s.sent} />
          <Stat label="נמסרו" value={s.delivered} sub={config?.tracking ? pct(s.delivered, s.sent) : 'אין מדידה'} />
          <Stat label="פתחו" value={s.opened} sub={pct(s.opened, s.delivered || s.sent)} />
          <Stat label="הקליקו" value={s.clicked} sub={pct(s.clicked, s.delivered || s.sent)} />
          <Stat label="הסירו את עצמם" value={s.unsubscribed} warn={s.unsubscribed > 0} />
          <Stat label="כתובת לא קיימת" value={s.bounced} warn={s.bounced > 0} />
          <Stat label="סימנו ספאם" value={s.complained} warn={s.complained > 0} />
          <Stat label="נכשלו" value={s.failed + s.uncertain} warn={s.failed + s.uncertain > 0} />
        </div>
      )}
      {!config?.tracking && <p className="text-xs text-gray-500">פתיחות והקלקות יימדדו אחרי חיבור ה-Configuration Set ב-Amazon (ראו ההוראות).</p>}

      {failures.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <h4 className="font-medium text-sm mb-2">לא נשלחו</h4>
          <ul className="text-xs space-y-1">
            {failures.map(f => <li key={f.email}><span dir="ltr">{f.email}</span> — {f.error}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

// ─── רשימות והסרות (מנהל) ───────────────────────────────────────────────────

function ListsPanel({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof emailApi.suppressions>> | null>(null);
  const [text, setText] = useState('');
  const [consent, setConsent] = useState('');
  const [listName, setListName] = useState('');
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(() => emailApi.suppressions().then(setData).catch(e => setMsg({ kind: 'err', text: e.message })), []);
  useEffect(() => { load(); }, [load]);

  async function doImport() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await emailApi.importList({ text, consent, listName });
      setMsg({ kind: 'ok', text: `יובאו ${r.imported} כתובות.${r.badCount ? ` ${r.badCount} שורות בלי מייל תקין דולגו (למשל: ${r.bad.slice(0, 3).join(' | ')}).` : ''} כתובות שכבר היו ברשימה לא השתנו.` });
      setText('');
      load();
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function addManual() {
    try { await emailApi.suppress(manual); setManual(''); load(); } catch (e) { setMsg({ kind: 'err', text: (e as Error).message }); }
  }

  async function unsuppress(email: string) {
    if (!confirm(`להחזיר את ${email} לרשימה?`)) return;
    try { await emailApi.unsuppress(email); load(); } catch (e) { setMsg({ kind: 'err', text: (e as Error).message }); }
  }

  const REASONS: Record<string, string> = { unsubscribed: 'הסיר את עצמו', bounced: 'כתובת לא קיימת', complained: 'סימן ספאם', manual: 'הוסר ידנית' };

  return (
    <div className="space-y-3">
      <button className="text-sm text-gray-500 hover:text-gray-800" onClick={onBack}>→ חזרה לדיוורים</button>
      {msg && <div className={`rounded-lg p-2.5 text-sm ${msg.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>{msg.text}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card title={`ייבוא רשימת תפוצה${data ? ` (כרגע ${data.subscribers} ברשימה)` : ''}`}>
          <p className="text-xs text-gray-600 mb-2">הדביקו שורות: מייל, ואפשר גם שם (מופרדים בפסיק). אפשר להדביק עמודות מאקסל. הייבוא לא נכנס ללידים.</p>
          <textarea className={`${inputCls} font-mono`} dir="ltr" rows={8} value={text} onChange={e => setText(e.target.value)} placeholder={'dana@example.com, דנה כהן\nyossi@example.com, יוסי'} />
          <Field label="מאיפה הגיעה ההסכמה שלהם? (חובה, נשמר כהוכחה)">
            <input className={inputCls} value={consent} onChange={e => setConsent(e.target.value)} placeholder="למשל: נרשמו לרשימה בדף הנחיתה של הוובינר, 2024–2026" />
          </Field>
          <Field label="שם הרשימה (לא חובה)">
            <input className={inputCls} value={listName} onChange={e => setListName(e.target.value)} />
          </Field>
          <button className={`${btnPrimary} mt-2`} disabled={busy || !text.trim() || !consent.trim()} onClick={doImport}>{busy ? 'מייבא…' : 'ייבוא'}</button>
        </Card>

        <Card title={`רשימת הסרה${data ? ` (${data.total})` : ''}`}>
          <p className="text-xs text-gray-600 mb-2">כתובות כאן לא יקבלו אף דיוור. נכנסות לבד כשמישהו מסיר את עצמו, כשהכתובת לא קיימת או כשמסמנים ספאם.</p>
          {data && (
            <div className="flex gap-2 flex-wrap text-xs mb-2">
              {Object.entries(data.byReason).map(([r, n]) => <span key={r} className="px-2 py-1 rounded-full bg-gray-100">{REASONS[r] ?? r}: {n}</span>)}
            </div>
          )}
          <div className="flex gap-2 mb-2">
            <input className={inputCls} dir="ltr" value={manual} onChange={e => setManual(e.target.value)} placeholder="להוסיף כתובת ידנית" />
            <button className={btnGhost} disabled={!manual.trim()} onClick={addManual}>הוספה</button>
          </div>
          <ul className="text-xs divide-y max-h-80 overflow-y-auto">
            {data?.recent.map(r => (
              <li key={r.email} className="py-1.5 flex items-center gap-2">
                <span dir="ltr" className="flex-1 truncate">{r.email}</span>
                <span className="text-gray-500">{REASONS[r.reason] ?? r.reason}</span>
                {r.reason === 'manual' && <button className="text-purple-700 hover:underline" onClick={() => unsuppress(r.email)}>החזרה</button>}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

// ─── רכיבים קטנים ────────────────────────────────────────────────────────────

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-2">
      <h4 className="font-bold text-sm text-gray-800">{title}</h4>
      {children}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs font-medium text-gray-600">{label}</span>
      {children}
      {hint && <span className="block text-xs text-gray-500">{hint}</span>}
    </label>
  );
}

function Check({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex items-center gap-2 cursor-pointer">
      <input type="checkbox" className="w-4 h-4 accent-purple-600" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function Chips({ options, selected, onToggle }: { options: { id: string; label: string }[]; selected: string[]; onToggle: (id: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map(o => (
        <button
          key={o.id}
          type="button"
          onClick={() => onToggle(o.id)}
          className={`text-xs px-2.5 py-1 rounded-full border ${selected.includes(o.id) ? 'bg-purple-600 text-white border-purple-600' : 'bg-white text-gray-700 border-gray-200 hover:border-purple-300'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Stat({ label, value, sub, warn }: { label: string; value: number; sub?: string; warn?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${warn ? 'border-amber-200 bg-amber-50' : 'border-gray-200 bg-white'}`}>
      <div className="text-xs text-gray-500">{label}</div>
      <div className="text-xl font-bold text-gray-800">{value}</div>
      {sub && <div className="text-xs text-gray-500">{sub}</div>}
    </div>
  );
}
