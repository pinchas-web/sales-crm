/**
 * פגישות — מודול בתוך ה-CRM.
 * משתמש באנשי הקשר (לידים), במוצרים (סוגי פגישה וחבילות), בלקוחות (רכישות = חבילות) ובמשימות הקיימים.
 * לשוניות: היום שלי · כל הפגישות · חבילות ותשלומים · תזכורות.
 */
import { useMemo, useState } from 'react';
import type { AppState, Client, Meeting, Task } from '../types';
import { permsOf } from '../permissions';
import { apiSendMeetingReminders } from '../api';
import { uid } from '../utils';
import {
  addDays, buildIcs, dayLabel, DEFAULT_WA_TEMPLATE, fillTemplate, googleCalendarUrl, israelToday,
  matchLeads, MEETING_STATUS_LABELS, meetingEvent, meetingsOn, packageUsage, PAYMENT_LABELS, reminderVars, WA_TEMPLATE_KEY, waLink,
} from '../../api/_lib/meetings';
import MeetingForm, { PaymentPicker } from './meetings/MeetingForm';
import { blankMeeting, STATUS_STYLE, type FollowUpDraft } from './meetings/shared';

type Tab = 'day' | 'list' | 'packages' | 'reminders';

export interface MeetingsViewProps {
  state: AppState;
  onSaveMeeting: (m: Meeting, followUp: FollowUpDraft | null) => void;
  onDeleteMeeting: (id: string) => void;
  onCreateLead: (name: string, phone: string, email: string) => string;
  onSaveClient: (c: Client) => void;
  onUpdateTask: (id: string, updates: Partial<Task>) => void;
  onSetLabel: (key: string, value: string) => void;
}

const card = 'bg-white rounded-2xl border border-gray-200/80 shadow-sm';

export default function MeetingsView(props: MeetingsViewProps) {
  const { state } = props;
  const perms = permsOf(state);
  const canPay = !!perms?.meetingPayments;
  const canEditTemplate = !!perms?.configKeys.includes('labels');
  const today = israelToday();
  const [tab, setTab] = useState<Tab>('day');
  const [editing, setEditing] = useState<{ m: Meeting; isNew: boolean } | null>(null);
  const [toast, setToast] = useState('');

  const leadName = (id: string) => state.leads.find(l => l.id === id)?.name ?? 'איש קשר';
  const typeName = (id?: string) => state.products.find(p => p.id === id)?.name ?? '';
  const flash = (t: string) => { setToast(t); window.setTimeout(() => setToast(''), 3500); };

  const openNew = (preset?: Partial<Meeting>) => setEditing({ m: blankMeeting(state, uid(), preset), isNew: true });
  const openEdit = (m: Meeting) => setEditing({ m, isNew: false });

  const tomorrow = addDays(today, 1);
  const tomorrowCount = meetingsOn(state.meetings, tomorrow).length;
  const pendingWa = meetingsOn(state.meetings, tomorrow).filter(m => !m.waReminderSentAt).length;

  const tabs: { id: Tab; label: string; badge?: number }[] = [
    { id: 'day', label: 'היום שלי' },
    { id: 'list', label: 'כל הפגישות' },
    { id: 'packages', label: canPay ? 'חבילות ותשלומים' : 'חבילות' },
    { id: 'reminders', label: 'תזכורות למחר', badge: pendingWa },
  ];

  const common = { state, today, leadName, typeName, onEdit: openEdit, onSave: props.onSaveMeeting, canPay };

  return (
    <div className="space-y-4 max-w-5xl mx-auto text-base">
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <div>
          <h1 className="text-2xl font-extrabold text-gray-900">פגישות</h1>
          <p className="text-gray-500">{dayLabel(today, today)} · {new Date().toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        </div>
        <button onClick={() => openNew()}
          className="bg-[#821828] hover:bg-[#5A0F1B] text-white font-bold rounded-xl px-5 py-3 shadow-sm">
          + פגישה חדשה
        </button>
      </div>

      <nav className="flex gap-1 overflow-x-auto scrollbar-hide bg-white rounded-2xl p-1 border border-gray-200/80" aria-label="תצוגות פגישות">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined}
            className={`relative flex-1 whitespace-nowrap rounded-xl px-3 py-2 font-semibold transition-all ${tab === t.id ? 'bg-[#821828] text-white shadow-sm' : 'text-gray-600 hover:bg-amber-50'}`}>
            {t.label}
            {!!t.badge && <span className="mr-1.5 inline-flex min-w-5 h-5 px-1 items-center justify-center rounded-full bg-amber-400 text-black text-xs font-extrabold">{t.badge}</span>}
          </button>
        ))}
      </nav>

      {tab === 'day' && <MyDay {...common} onUpdateTask={props.onUpdateTask} tomorrowCount={tomorrowCount} pendingWa={pendingWa}
        goReminders={() => setTab('reminders')} onNew={openNew} />}
      {tab === 'list' && <AllMeetings {...common} flash={flash} />}
      {tab === 'packages' && <Packages {...common} onSaveClient={props.onSaveClient} />}
      {tab === 'reminders' && <Reminders {...common} canEditTemplate={canEditTemplate} onSetLabel={props.onSetLabel} flash={flash}
        canSendEmail={!!perms?.allRecords && canPay} />}

      {editing && (
        <MeetingForm state={state} initial={editing.m} isNew={editing.isNew} canPay={canPay} newId={uid}
          onClose={() => setEditing(null)}
          onSave={(m, fu) => { props.onSaveMeeting(m, fu); setEditing(null); flash(editing.isNew ? 'הפגישה נקבעה ✓' : 'נשמר ✓'); }}
          onDelete={id => { props.onDeleteMeeting(id); setEditing(null); flash('הפגישה נמחקה'); }}
          onCreateLead={props.onCreateLead}
          onSaveClient={props.onSaveClient} />
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] bg-green-700 text-white font-semibold px-5 py-3 rounded-xl shadow-lg" role="status">{toast}</div>
      )}
    </div>
  );
}

// ─── שורה של פגישה ────────────────────────────────────────────────────────────

interface CommonProps {
  state: AppState;
  today: string;
  canPay: boolean;
  leadName: (id: string) => string;
  typeName: (id?: string) => string;
  onEdit: (m: Meeting) => void;
  onSave: (m: Meeting, fu: FollowUpDraft | null) => void;
}

function MeetingRow({ m, showDate, ...c }: CommonProps & { m: Meeting; showDate?: boolean }) {
  const name = c.leadName(m.leadId);
  const type = c.typeName(m.productId);
  const product = c.state.products.find(p => p.id === m.productId);
  const usage = m.clientId && product?.sessionCount ? packageUsage(m.clientId, product.sessionCount, c.state.meetings) : null;
  const pkgPay = m.clientId ? c.state.clients.find(x => x.id === m.clientId)?.paymentStatus : undefined;
  const pay = m.clientId ? pkgPay : m.paymentStatus;
  const cal = googleCalendarUrl(meetingEvent(m, name, type));
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 px-4 py-3">
      <button onClick={() => c.onEdit(m)} className="flex items-center gap-3 flex-1 min-w-0 text-right">
        <div className="w-16 shrink-0 text-center">
          <p className="text-lg font-extrabold text-gray-900 leading-none">{m.time}</p>
          {showDate && <p className="text-xs text-gray-500 mt-1">{dayLabel(m.date, c.today)}</p>}
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-bold text-gray-900 truncate">{name}</p>
          <p className="text-sm text-gray-500 truncate">
            {[type || 'פגישה', m.link ? 'זום' : m.place, usage && `${usage.used}/${usage.total} בחבילה`].filter(Boolean).join(' · ')}
          </p>
          <span className="flex flex-wrap gap-1.5 mt-1">
            <span className={`text-xs font-bold px-2 py-0.5 rounded-full border ${STATUS_STYLE[m.status]}`}>{MEETING_STATUS_LABELS[m.status]}</span>
            {c.canPay && pay && <span className={`text-xs font-bold px-2 py-0.5 rounded-full border ${pay === 'paid' ? 'bg-green-50 text-green-800 border-green-200' : pay === 'waiting' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-gray-50 text-gray-500 border-gray-200'}`}>{PAYMENT_LABELS[pay]}</span>}
          </span>
        </div>
      </button>
      <div className="flex flex-wrap gap-2 shrink-0 sm:mr-0 mr-[4.75rem]">
        {m.status === 'scheduled' && m.date <= c.today && (
          <button onClick={() => c.onEdit({ ...m, status: 'held' })}
            className="text-sm font-semibold px-3 py-1.5 rounded-xl bg-green-50 text-green-800 border border-green-200 hover:bg-green-100">התקיימה ✓</button>
        )}
        {m.link && m.status === 'scheduled' && (
          <a href={m.link} target="_blank" rel="noopener noreferrer"
            className="text-sm font-semibold px-3 py-1.5 rounded-xl bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100">כניסה לזום</a>
        )}
        {m.status === 'scheduled' && (
          <a href={cal} target="_blank" rel="noopener noreferrer" title="הוספה ליומן גוגל"
            className="text-sm font-semibold px-3 py-1.5 rounded-xl bg-white text-gray-700 border border-gray-200 hover:bg-amber-50">+ ליומן</a>
        )}
      </div>
    </div>
  );
}

function List({ items, empty, ...c }: CommonProps & { items: Meeting[]; empty: string; showDate?: boolean }) {
  if (!items.length) return <p className="px-4 py-6 text-center text-gray-500">{empty}</p>;
  return <div className="divide-y divide-gray-100">{items.map(m => <MeetingRow key={m.id} m={m} {...c} />)}</div>;
}

// ─── היום שלי ─────────────────────────────────────────────────────────────────

function MyDay({ onUpdateTask, tomorrowCount, pendingWa, goReminders, onNew, ...c }: CommonProps & {
  onUpdateTask: (id: string, u: Partial<Task>) => void;
  tomorrowCount: number; pendingWa: number;
  goReminders: () => void; onNew: (p?: Partial<Meeting>) => void;
}) {
  const { state, today } = c;
  const todays = state.meetings.filter(m => m.date === today && m.status !== 'cancelled').sort((a, b) => a.time.localeCompare(b.time));
  const needUpdate = state.meetings.filter(m => m.date < today && m.status === 'scheduled').sort((a, b) => b.date.localeCompare(a.date));
  const followUps = state.tasks
    .filter(t => !t.done && t.assigned_to === state.currentUserId && t.due_date <= today)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || (a.time ?? '').localeCompare(b.time ?? ''));

  return (
    <div className="grid lg:grid-cols-5 gap-4">
      <section className={`${card} lg:col-span-3 overflow-hidden`}>
        <div className="px-4 py-3 bg-gradient-to-l from-[#5A0F1B] to-[#A31F31] text-white flex items-center justify-between">
          <h2 className="font-extrabold text-lg">הפגישות של היום</h2>
          <span className="bg-white/20 rounded-full px-2.5 py-0.5 text-sm font-bold">{todays.length}</span>
        </div>
        {todays.length ? <List {...c} items={todays} empty="" /> : (
          <div className="px-4 py-8 text-center space-y-3">
            <p className="text-gray-600">אין פגישות היום.</p>
            <button onClick={() => onNew({ date: today })} className="font-semibold text-[#821828] hover:underline">+ לקבוע פגישה להיום</button>
          </div>
        )}
        {needUpdate.length > 0 && (
          <div className="border-t border-amber-200 bg-amber-50/50">
            <p className="px-4 pt-3 font-bold text-amber-900">לעדכן מה קרה ({needUpdate.length})</p>
            <p className="px-4 text-sm text-amber-800">פגישות שעברו ועדיין מסומנות "נקבעה".</p>
            <List {...c} items={needUpdate.slice(0, 8)} empty="" showDate />
          </div>
        )}
      </section>

      <div className="lg:col-span-2 space-y-4">
        <section className={`${card} overflow-hidden`}>
          <div className="px-4 py-3 border-b flex items-center justify-between">
            <h2 className="font-extrabold text-gray-900">משימות המשך להיום</h2>
            <span className="text-sm text-gray-500">{followUps.length}</span>
          </div>
          {followUps.length ? (
            <ul className="divide-y divide-gray-100">
              {followUps.map(t => {
                const late = t.due_date < today;
                return (
                  <li key={t.id} className="flex items-start gap-3 px-4 py-3">
                    <input type="checkbox" className="w-5 h-5 mt-0.5 accent-green-700" aria-label="בוצע"
                      checked={t.done} onChange={() => onUpdateTask(t.id, { done: true })} />
                    <div className="min-w-0 flex-1">
                      <p className="text-gray-900">{t.note}</p>
                      <p className={`text-sm ${late ? 'text-red-700 font-semibold' : 'text-gray-500'}`}>
                        {t.lead_id ? `${c.leadName(t.lead_id)} · ` : ''}{late ? `באיחור (${dayLabel(t.due_date, today)})` : 'היום'}{t.time ? ` · ${t.time}` : ''}
                      </p>
                    </div>
                    {t.lead_id && (
                      <button onClick={() => onNew({ leadId: t.lead_id, date: addDays(today, 1) })}
                        className="text-sm text-[#821828] font-semibold hover:underline shrink-0">לקבוע פגישה</button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : <p className="px-4 py-6 text-center text-gray-500">אין משימות פתוחות להיום.</p>}
        </section>

        <button onClick={goReminders} className={`${card} w-full text-right px-4 py-4 hover:border-amber-300`}>
          <p className="font-extrabold text-gray-900">מחר: {tomorrowCount} פגישות</p>
          <p className={pendingWa ? 'text-amber-800 font-semibold' : 'text-green-700'}>
            {tomorrowCount === 0 ? 'אין תזכורות לשלוח' : pendingWa ? `${pendingWa} תזכורות בוואטסאפ עוד לא נשלחו ←` : 'כל התזכורות בוואטסאפ נשלחו ✓'}
          </p>
        </button>
      </div>
    </div>
  );
}

// ─── כל הפגישות ───────────────────────────────────────────────────────────────

function AllMeetings({ flash, ...c }: CommonProps & { flash: (t: string) => void }) {
  const { state, today } = c;
  const [q, setQ] = useState('');
  const [when, setWhen] = useState<'upcoming' | 'past' | 'all'>('upcoming');
  const items = useMemo(() => {
    const ids = q.trim() ? new Set(matchLeads(state.leads, q, 10000).map(l => l.id)) : null;
    return state.meetings
      .filter(m => !ids || ids.has(m.leadId))
      .filter(m => when === 'all' || (when === 'upcoming' ? m.date >= today : m.date < today))
      .sort((a, b) => (when === 'past' ? -1 : 1) * (a.date.localeCompare(b.date) || a.time.localeCompare(b.time)));
  }, [state.meetings, state.leads, q, when, today]);

  const groups = useMemo(() => {
    const g = new Map<string, Meeting[]>();
    for (const m of items) g.set(m.date, [...(g.get(m.date) ?? []), m]);
    return [...g.entries()];
  }, [items]);

  function exportIcs() {
    const up = state.meetings.filter(m => m.date >= today && m.status === 'scheduled');
    if (!up.length) { flash('אין פגישות קרובות'); return; }
    const ics = buildIcs(up.map(m => meetingEvent(m, c.leadName(m.leadId), c.typeName(m.productId))));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    a.download = `פגישות-${today}.ics`;
    a.click();
    URL.revokeObjectURL(a.href);
    flash(`ירד קובץ יומן עם ${up.length} פגישות`);
  }

  return (
    <section className={`${card} overflow-hidden`}>
      <div className="p-3 flex flex-wrap gap-2 border-b">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="חיפוש לפי שם או טלפון" aria-label="חיפוש"
          className="flex-1 min-w-48 border border-gray-300 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-amber-400/50" />
        <select value={when} onChange={e => setWhen(e.target.value as typeof when)} aria-label="אילו פגישות"
          className="border border-gray-300 rounded-xl px-3 py-2 bg-white">
          <option value="upcoming">קרובות</option>
          <option value="past">שעברו</option>
          <option value="all">הכל</option>
        </select>
        <button onClick={exportIcs} title="קובץ לייבוא ביומן גוגל, אאוטלוק או אייפון"
          className="border border-gray-300 rounded-xl px-3 py-2 font-semibold text-gray-700 hover:bg-amber-50">הורדה ליומן (.ics)</button>
      </div>
      {groups.length === 0 && <p className="px-4 py-8 text-center text-gray-500">{q ? 'לא נמצאו פגישות' : when === 'upcoming' ? 'אין פגישות קרובות' : 'אין פגישות'}</p>}
      {groups.map(([date, ms]) => (
        <div key={date}>
          <p className="px-4 py-2 bg-gray-50 text-sm font-bold text-gray-600 border-y border-gray-100">
            {dayLabel(date, today)} · {new Date(`${date}T12:00:00Z`).toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: 'numeric' })}
          </p>
          <List {...c} items={ms} empty="" />
        </div>
      ))}
    </section>
  );
}

// ─── חבילות ותשלומים ──────────────────────────────────────────────────────────

function Packages({ onSaveClient, ...c }: CommonProps & { onSaveClient: (cl: Client) => void }) {
  const { state } = c;
  const rows = state.clients
    .map(cl => {
      const p = state.products.find(x => x.id === cl.productId);
      return { cl, p, usage: packageUsage(cl.id, p?.sessionCount, state.meetings) };
    })
    .filter(r => r.p?.sessionCount || r.usage.used > 0 || state.meetings.some(m => m.clientId === r.cl.id))
    .sort((a, b) => (a.usage.remaining ?? 99) - (b.usage.remaining ?? 99));
  const waitingSingles = state.meetings.filter(m => !m.clientId && m.paymentStatus === 'waiting');
  const noPackages = !state.products.some(p => p.sessionCount);

  return (
    <div className="space-y-4">
      <section className={`${card} overflow-hidden`}>
        <div className="px-4 py-3 border-b">
          <h2 className="font-extrabold text-gray-900">חבילות פגישות</h2>
          <p className="text-sm text-gray-500">כל פגישה שמסומנת "התקיימה" יורדת מהחבילה.</p>
        </div>
        {noPackages && (
          <p className="px-4 py-4 text-gray-600 bg-amber-50/50">
            עוד אין מוצר שמוגדר כחבילת פגישות. במסך <b>מוצרים</b> ← עריכת מוצר ← "כמה פגישות בחבילה".
          </p>
        )}
        {rows.length === 0 && !noPackages && <p className="px-4 py-6 text-center text-gray-500">אין עדיין רכישות של חבילות.</p>}
        <ul className="divide-y divide-gray-100">
          {rows.map(({ cl, p, usage }) => {
            const pct = usage.total ? Math.min(100, Math.round(usage.used / usage.total * 100)) : 0;
            const low = usage.remaining !== undefined && usage.remaining <= 1;
            return (
              <li key={cl.id} className="px-4 py-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-bold text-gray-900 flex-1 min-w-0 truncate">{c.leadName(cl.leadId)} · <span className="font-normal text-gray-600">{p?.name ?? 'מוצר'}</span></p>
                  {usage.total !== undefined && (
                    <p className={`text-sm font-semibold ${low ? 'text-red-700' : 'text-gray-700'}`}>
                      {usage.used} מתוך {usage.total} · {usage.remaining! < 0 ? `חריגה של ${-usage.remaining!}` : `נשארו ${usage.remaining}`}
                    </p>
                  )}
                </div>
                {usage.total !== undefined && (
                  <div className="h-2 rounded-full bg-gray-100 overflow-hidden" aria-hidden="true">
                    <div className={`h-full ${low ? 'bg-red-500' : 'bg-[#A31F31]'}`} style={{ width: `${pct}%` }} />
                  </div>
                )}
                {c.canPay && <PaymentPicker value={cl.paymentStatus ?? ''} onChange={v => onSaveClient({ ...cl, paymentStatus: v || undefined })} />}
              </li>
            );
          })}
        </ul>
      </section>

      {c.canPay && (
        <section className={`${card} overflow-hidden`}>
          <div className="px-4 py-3 border-b"><h2 className="font-extrabold text-gray-900">פגישות בודדות שממתינות לתשלום</h2></div>
          <List {...c} items={waitingSingles} empty="אין פגישות שממתינות לתשלום." showDate />
        </section>
      )}
    </div>
  );
}

// ─── תזכורות ──────────────────────────────────────────────────────────────────

function Reminders({ canEditTemplate, onSetLabel, flash, canSendEmail, ...c }: CommonProps & {
  canEditTemplate: boolean; onSetLabel: (k: string, v: string) => void; flash: (t: string) => void; canSendEmail: boolean;
}) {
  const { state, today } = c;
  const tomorrow = addDays(today, 1);
  const list = meetingsOn(state.meetings, tomorrow);
  const saved = state.labels[WA_TEMPLATE_KEY] || DEFAULT_WA_TEMPLATE;
  const [tpl, setTpl] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [mailMsg, setMailMsg] = useState('');

  const textFor = (m: Meeting, template = saved) =>
    fillTemplate(template, reminderVars(m, c.leadName(m.leadId), c.typeName(m.productId), today) as unknown as Record<string, string>);

  async function sendEmails() {
    setBusy(true); setMailMsg('');
    try {
      const r = await apiSendMeetingReminders();
      setMailMsg(r.notConfigured ? 'שליחת מיילים עוד לא מחוברת בשרת (פרטי ה-SMTP חסרים).'
        : `נשלחו ${r.sent} מיילים${r.noEmail ? ` · ל-${r.noEmail} אין כתובת מייל` : ''}${r.failed ? ` · ${r.failed} נכשלו` : ''}.`);
    } catch {
      setMailMsg('השליחה לא הצליחה. נסה שוב בעוד רגע.');
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <section className={`${card} overflow-hidden`}>
        <div className="px-4 py-3 border-b">
          <h2 className="font-extrabold text-gray-900">תזכורות לפגישות של מחר ({list.length})</h2>
          <p className="text-sm text-gray-500">לוחצים "שליחה", וואטסאפ נפתח עם ההודעה מוכנה. לוחצים שם "שלח". חינם, בלי חיבור.</p>
        </div>
        {list.length === 0 && <p className="px-4 py-6 text-center text-gray-500">אין פגישות מחר.</p>}
        <ul className="divide-y divide-gray-100">
          {list.map(m => {
            const lead = state.leads.find(l => l.id === m.leadId);
            const href = lead?.phone ? waLink(lead.phone, textFor(m)) : '';
            const sent = !!m.waReminderSentAt;
            return (
              <li key={m.id} className="px-4 py-3 flex flex-wrap items-center gap-3">
                <div className="flex-1 min-w-40">
                  <p className="font-bold text-gray-900">{m.time} · {c.leadName(m.leadId)}</p>
                  <p className="text-sm text-gray-500">
                    {m.emailReminderSentAt ? 'מייל: נשלח ✓' : lead?.email ? 'מייל: יישלח אוטומטית' : 'מייל: אין כתובת'}
                  </p>
                </div>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer"
                    onClick={() => c.onSave({ ...m, waReminderSentAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, null)}
                    className={`rounded-xl px-4 py-2 font-bold ${sent ? 'bg-white border border-gray-300 text-gray-600' : 'bg-green-600 text-white hover:bg-green-700'}`}>
                    {sent ? 'נשלחה ✓ · לשלוח שוב' : 'שליחה בוואטסאפ'}
                  </a>
                ) : <span className="text-sm text-gray-500">אין טלפון</span>}
                {sent && (
                  <button onClick={() => c.onSave({ ...m, waReminderSentAt: undefined, updatedAt: new Date().toISOString() }, null)}
                    className="text-sm text-gray-500 hover:underline">סימון כלא נשלחה</button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className={`${card} p-4 space-y-3`}>
        <h2 className="font-extrabold text-gray-900">תזכורת במייל</h2>
        <p className="text-gray-600">כל יום אחר הצהריים המערכת שולחת לבד מייל תזכורת לכל מי שיש לו פגישה מחר ויש לו כתובת מייל. אותו נוסח כמו בוואטסאפ.</p>
        {canSendEmail && (
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={sendEmails} disabled={busy}
              className="rounded-xl px-4 py-2 font-semibold border border-gray-300 hover:bg-amber-50 disabled:opacity-50">
              {busy ? 'שולח…' : 'לשלוח את המיילים של מחר עכשיו'}
            </button>
            {mailMsg && <p className="text-gray-700" role="status">{mailMsg}</p>}
          </div>
        )}
      </section>

      <section className={`${card} p-4 space-y-3`}>
        <h2 className="font-extrabold text-gray-900">נוסח התזכורת</h2>
        {canEditTemplate ? (
          <>
            <p className="text-sm text-gray-500">
              אפשר להשתמש ב: {['{שם}', '{יום}', '{שעה}', '{מקום}', '{קישור}', '{נושא}'].map(v => <code key={v} className="mx-0.5 px-1 rounded bg-gray-100">{v}</code>)}.
              שורה עם פרט שחסר (למשל אין קישור לזום) לא תופיע.
            </p>
            <textarea value={tpl} onChange={e => setTpl(e.target.value)} rows={6} aria-label="נוסח התזכורת"
              className="border border-gray-300 rounded-xl px-3 py-2 w-full focus:outline-none focus:ring-2 focus:ring-amber-400/50" />
            <div className="flex flex-wrap gap-2">
              <button onClick={() => { onSetLabel(WA_TEMPLATE_KEY, tpl.trim()); flash('הנוסח נשמר ✓'); }} disabled={tpl.trim() === saved}
                className="rounded-xl px-4 py-2 font-bold bg-[#821828] text-white hover:bg-[#5A0F1B] disabled:opacity-40">שמירת הנוסח</button>
              <button onClick={() => setTpl(DEFAULT_WA_TEMPLATE)} className="rounded-xl px-4 py-2 text-gray-600 hover:bg-gray-100">חזרה לנוסח המקורי</button>
            </div>
          </>
        ) : <p className="text-sm text-gray-500">רק מנהל יכול לשנות את הנוסח.</p>}
        {list[0] && (
          <div>
            <p className="text-sm font-semibold text-gray-600 mb-1">כך זה ייראה ל{c.leadName(list[0].leadId)}:</p>
            <div className="whitespace-pre-line bg-[#e7ffdb] border border-green-200 rounded-xl p-3 text-gray-900">{textFor(list[0], tpl)}</div>
          </div>
        )}
      </section>
    </div>
  );
}
