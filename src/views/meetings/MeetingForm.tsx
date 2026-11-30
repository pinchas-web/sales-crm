/**
 * טופס פגישה: איש קשר, סוג (מוצר), מועד, מקום/זום, סטטוס, סיכום ומשימה לבית,
 * חבילה ותשלום, ומשימת המשך כשהפגישה התקיימה.
 */
import { useMemo, useState } from 'react';
import type { AppState, Client, Lead, Meeting, MeetingStatus, PaymentStatus } from '../../types';
import { Modal, ConfirmDialog } from '../../ui';
import {
  addDays, DURATIONS, findPackage, israelToday, MEETING_STATUS_LABELS, packageUsage, PAYMENT_LABELS,
} from '../../../api/_lib/meetings';
import ContactPicker from './ContactPicker';
import { STATUS_STYLE, type FollowUpDraft } from './shared';



const field = 'border border-gray-300 rounded-[12px] px-3 py-2 text-base w-full bg-white focus:outline-none focus:ring-2 focus:ring-amber-400/50 focus:border-amber-500';
const label = 'block text-sm font-semibold text-gray-700 mb-1';

export default function MeetingForm({
  state, initial, isNew, canPay, onClose, onSave, onDelete, onCreateLead, onSaveClient, newId,
}: {
  state: AppState;
  initial: Meeting;
  isNew: boolean;
  canPay: boolean;
  onClose: () => void;
  onSave: (m: Meeting, followUp: FollowUpDraft | null) => void;
  onDelete: (id: string) => void;
  onCreateLead: (name: string, phone: string, email: string) => string;
  onSaveClient: (c: Client) => void;
  newId: () => string;
}) {
  const [m, setM] = useState<Meeting>(initial);
  const [err, setErr] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);
  const [wantFollowUp, setWantFollowUp] = useState(!initial.followUpTaskId);
  const lead: Lead | undefined = state.leads.find(l => l.id === m.leadId);
  const [fu, setFu] = useState<FollowUpDraft>({ date: addDays(israelToday(), 7), note: '' });
  const set = (p: Partial<Meeting>) => setM(x => ({ ...x, ...p }));

  const products = state.products.filter(p => p.active || p.id === m.productId);
  const product = state.products.find(p => p.id === m.productId);
  const pkg = useMemo(
    () => (m.clientId && state.clients.find(c => c.id === m.clientId)) || findPackage(state.clients, m.leadId, m.productId),
    [state.clients, m.clientId, m.leadId, m.productId],
  );
  // הספירה כוללת את הפגישה הזו כפי שהיא בטופס עכשיו
  const usage = pkg && packageUsage(pkg.id, product?.sessionCount,
    [...state.meetings.filter(x => x.id !== m.id), { ...m, clientId: pkg.id }]);

  function openPackage() {
    if (!product || !lead) return;
    const c: Client = {
      id: newId(), leadId: lead.id, productId: product.id, dealValue: product.price,
      closedAt: new Date().toISOString(), assignedTo: state.currentUserId,
      onboardingProgress: {}, customSteps: [], paymentStatus: 'waiting',
    };
    onSaveClient(c);
    set({ clientId: c.id });
  }

  function submit() {
    if (!m.leadId) { setErr('צריך לבחור איש קשר'); return; }
    if (!m.date || !m.time) { setErr('צריך תאריך ושעה'); return; }
    const showFu = m.status === 'held' && !m.followUpTaskId && wantFollowUp;
    const note = fu.note.trim() || `המשך אחרי פגישה — ${lead?.name ?? ''}`;
    onSave(
      { ...m, clientId: pkg?.id, updatedAt: new Date().toISOString() },
      showFu ? { date: fu.date, note } : null,
    );
  }

  const overUsed = usage?.remaining !== undefined && usage.remaining < 0;

  return (
    <Modal open onClose={onClose} title={isNew ? '📅 פגישה חדשה' : `📅 פגישה עם ${lead?.name ?? ''}`} wide>
      <div className="space-y-4 text-base">
        <div>
          <label className={label}>עם מי *</label>
          <ContactPicker leads={state.leads} value={m.leadId} onChange={id => set({ leadId: id, clientId: undefined })} onCreate={onCreateLead} />
        </div>

        <div>
          <label className={label} htmlFor="mt-type">סוג הפגישה</label>
          <select id="mt-type" value={m.productId ?? ''} onChange={e => set({ productId: e.target.value || undefined, clientId: undefined })} className={field}>
            <option value="">פגישה כללית</option>
            {products.map(p => <option key={p.id} value={p.id}>{p.name}{p.sessionCount ? ` (חבילה של ${p.sessionCount})` : ''}</option>)}
          </select>
        </div>

        {/* חבילה */}
        {m.leadId && product?.sessionCount ? (
          pkg ? (
            <div className={`rounded-[12px] border p-3 ${overUsed ? 'border-red-300 bg-red-50' : 'border-amber-200 bg-amber-50/60'}`}>
              <p className="font-bold text-gray-900">חבילת {product.name}</p>
              <p className="text-gray-700">
                נוצלו {usage!.used} מתוך {usage!.total} · {overUsed ? <b className="text-red-700">חריגה של {-usage!.remaining!}</b> : <>נשארו <b>{usage!.remaining}</b></>}
              </p>
              {m.status !== 'held' && <p className="text-sm text-gray-500">הפגישה תרד מהחבילה כשתסמן "התקיימה".</p>}
            </div>
          ) : (
            <div className="rounded-[12px] border border-gray-200 bg-gray-50 p-3 text-gray-700">
              <p>ל{lead?.name} עוד אין רכישה רשומה של {product.name}.</p>
              {canPay && <button type="button" onClick={openPackage} className="mt-1 font-semibold text-[#821828] hover:underline">+ רישום רכישת החבילה ({product.sessionCount} פגישות)</button>}
            </div>
          )
        ) : null}

        <div className="flex flex-wrap gap-3">
          <div className="flex-1 min-w-[9rem]">
            <label className={label} htmlFor="mt-date">תאריך *</label>
            <input id="mt-date" type="date" value={m.date} onChange={e => set({ date: e.target.value })} className={field} />
          </div>
          <div className="flex-1 min-w-[7rem]">
            <label className={label} htmlFor="mt-time">שעה *</label>
            <input id="mt-time" type="time" value={m.time} onChange={e => set({ time: e.target.value })} className={field} />
          </div>
          <div className="flex-1 min-w-[8rem]">
            <label className={label} htmlFor="mt-dur">משך</label>
            <select id="mt-dur" value={m.durationMin} onChange={e => set({ durationMin: Number(e.target.value) })} className={field}>
              {[...new Set([...DURATIONS, m.durationMin])].sort((a, b) => a - b).map(d => <option key={d} value={d}>{d < 60 ? `${d} דקות` : d === 60 ? 'שעה' : d === 90 ? 'שעה וחצי' : d === 120 ? 'שעתיים' : `${d} דקות`}</option>)}
            </select>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className={label} htmlFor="mt-place">מקום</label>
            <input id="mt-place" value={m.place ?? ''} onChange={e => set({ place: e.target.value })} placeholder="למשל: הקליניקה, בני ברק" className={field} />
          </div>
          <div>
            <label className={label} htmlFor="mt-link">קישור לזום</label>
            <input id="mt-link" value={m.link ?? ''} onChange={e => set({ link: e.target.value.trim() })} placeholder="https://zoom.us/j/…" dir="ltr" className={field} />
          </div>
        </div>

        <div>
          <span className={label}>סטטוס</span>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="radiogroup" aria-label="סטטוס">
            {(Object.keys(MEETING_STATUS_LABELS) as MeetingStatus[]).map(s => (
              <button key={s} type="button" role="radio" aria-checked={m.status === s} onClick={() => set({ status: s })}
                className={`rounded-[12px] border py-2 font-semibold transition-all ${m.status === s ? `${STATUS_STYLE[s]} ring-2 ring-offset-1 ring-amber-400` : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}>
                {MEETING_STATUS_LABELS[s]}
              </button>
            ))}
          </div>
        </div>

        {m.status === 'held' && !m.followUpTaskId && (
          <div className="rounded-[12px] border border-green-200 bg-green-50/60 p-3 space-y-2">
            <label className="flex items-center gap-2 font-semibold text-gray-800">
              <input type="checkbox" checked={wantFollowUp} onChange={e => setWantFollowUp(e.target.checked)} className="w-5 h-5 accent-green-700" />
              ליצור משימת המשך
            </label>
            {wantFollowUp && (
              <div className="grid sm:grid-cols-3 gap-2">
                <input type="date" value={fu.date} onChange={e => setFu(f => ({ ...f, date: e.target.value }))} className={field} aria-label="תאריך משימת ההמשך" />
                <input value={fu.note} onChange={e => setFu(f => ({ ...f, note: e.target.value }))} placeholder={`המשך אחרי פגישה — ${lead?.name ?? ''}`} className={`${field} sm:col-span-2`} aria-label="מה לעשות" />
              </div>
            )}
          </div>
        )}
        {m.followUpTaskId && <p className="text-sm text-green-700">✓ נוצרה משימת המשך (במסך המשימות)</p>}

        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className={label} htmlFor="mt-sum">סיכום הפגישה</label>
            <textarea id="mt-sum" rows={4} value={m.summary ?? ''} onChange={e => set({ summary: e.target.value })} placeholder="מה עלה, מה סיכמנו" className={field} />
          </div>
          <div>
            <label className={label} htmlFor="mt-hw">משימה לבית</label>
            <textarea id="mt-hw" rows={4} value={m.homework ?? ''} onChange={e => set({ homework: e.target.value })} placeholder="מה המטופל עושה עד הפגישה הבאה" className={field} />
          </div>
        </div>

        {canPay && (
          <div>
            <span className={label}>{pkg ? `תשלום על החבילה (${pkg.dealValue ? `₪${pkg.dealValue.toLocaleString('he-IL')}` : product?.name})` : 'תשלום על הפגישה'}</span>
            <PaymentPicker
              value={(pkg ? pkg.paymentStatus : m.paymentStatus) || ''}
              onChange={v => pkg ? onSaveClient({ ...pkg, paymentStatus: v || undefined }) : set({ paymentStatus: v })} />
          </div>
        )}

        {err && <p className="text-red-600 font-semibold" role="alert">{err}</p>}

        <div className="flex flex-wrap gap-2 pt-2 border-t">
          <button type="button" onClick={submit}
            className="flex-1 min-w-40 bg-[#821828] text-white rounded-[12px] py-3 font-bold text-base hover:bg-[#5A0F1B] shadow-sm">
            {isNew ? 'קביעת הפגישה' : 'שמירה'}
          </button>
          <button type="button" onClick={onClose} className="px-5 rounded-[12px] border border-gray-300 text-gray-700 hover:bg-gray-50">ביטול</button>
          {!isNew && <button type="button" onClick={() => setConfirmDel(true)} className="px-4 rounded-[12px] text-red-700 hover:bg-red-50">מחיקה</button>}
        </div>
      </div>
      <ConfirmDialog open={confirmDel} message="למחוק את הפגישה? אי אפשר לבטל את זה." onCancel={() => setConfirmDel(false)}
        onConfirm={() => { setConfirmDel(false); onDelete(m.id); }} />
    </Modal>
  );
}

export function PaymentPicker({ value, onChange }: { value: PaymentStatus | ''; onChange: (v: PaymentStatus | '') => void }) {
  const opts: [PaymentStatus | '', string, string][] = [
    ['', 'לא רלוונטי', 'bg-white text-gray-600 border-gray-200'],
    ['waiting', PAYMENT_LABELS.waiting, 'bg-amber-50 text-amber-800 border-amber-300'],
    ['paid', PAYMENT_LABELS.paid, 'bg-green-50 text-green-800 border-green-300'],
    ['cancelled', PAYMENT_LABELS.cancelled, 'bg-gray-100 text-gray-600 border-gray-300'],
  ];
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="radiogroup" aria-label="מצב תשלום">
      {opts.map(([v, l, cls]) => (
        <button key={v || 'none'} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`rounded-[12px] border py-2 text-sm font-semibold ${value === v ? `${cls} ring-2 ring-offset-1 ring-amber-400` : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50'}`}>
          {l}
        </button>
      ))}
    </div>
  );
}
