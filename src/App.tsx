/**
 * נקודת השליטה המרכזית של האפליקציה.
 * מנהל state גלובלי, כל ה-handlers, מנוע האוטומציות, והניווט.
 * Auth: Supabase → JWT → /api/state (Vercel Serverless Functions)
 */
import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, apiLoadState, apiSavePatch, apiGetCurrentUser, SaveError } from './api';
import { diffState, emptyBase, isEmptyPatch, rebase, snapshot } from './sync';
import type { AppState, Lead, Activity, Task, Product, Client, ChatMessage, PinnedNote, CustomField, Course, Lesson, ContentItem, Meeting } from './types';
import type { FollowUpDraft } from './views/meetings/shared';
import { israelToday } from '../api/_lib/meetings';
import { SEED_STATE } from './seed';
import { uid, TODAY, getL, calcScore } from './utils';
import { permsFor, tabsFor, ROLE_LABELS, isRole } from './permissions';
import { DEPARTMENTS, SHARED_TABS } from './departments';

import LoginScreen, { ResetPasswordScreen } from './views/LoginScreen';
import HomePage      from './views/HomePage';
import LeadsView     from './views/LeadsView';
// טעינה עצלה — CoursesView כולל pdfjs-dist, מופרד לchunk נפרד
const CoursesView = lazy(() => import('./views/CoursesView'));
import ClientsView   from './views/ClientsView';
import ProductsView  from './views/ProductsView';
import TasksView     from './views/TasksView';
import DataView      from './views/DataView';
import ChatView      from './views/ChatView';
import SettingsPanel   from './views/SettingsPanel';
import MarketingView   from './views/MarketingView';
import FinanceView     from './views/FinanceView';
import MeetingsView    from './views/MeetingsView';

// ─── State merge ──────────────────────────────────────────────────────────────

// מיזוג state שנטען מה-server עם ה-seed הקיים
function mergeState(parsed: Partial<AppState>): AppState {
  return {
    ...SEED_STATE,
    ...parsed,
    navConfig: SEED_STATE.navConfig.map(tab => {
      const saved = (parsed.navConfig ?? []).find((t: { id: string }) => t.id === tab.id);
      return saved ?? tab;
    }),
    labels: { ...(parsed.labels ?? {}) },
    meetings: parsed.meetings ?? [],
  };
}

// ─── Client Onboarding Pop-up ─────────────────────────────────────────────────

function ClientOnboardingPopup({ lead, state, onConfirm, onCancel }: {
  lead: Lead;
  state: AppState;
  onConfirm: (productId: string, dealValue: number, assignedTo: string) => void;
  onCancel: () => void;
}) {
  const activeProducts = state.products.filter(p => p.active);
  const [productId, setProductId]   = useState(lead.interestedIn[0] ?? activeProducts[0]?.id ?? '');
  const [dealValue, setDealValue]   = useState(String(lead.dealValue ?? state.products.find(p => p.id === (lead.interestedIn[0] ?? activeProducts[0]?.id))?.price ?? 0));
  const [assignedTo, setAssignedTo] = useState(lead.assigned_to);

  const selectedProduct = state.products.find(p => p.id === productId);

  function handleProductChange(pid: string) {
    setProductId(pid);
    const p = state.products.find(pr => pr.id === pid);
    if (p) setDealValue(String(p.price));
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
      <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full">
        <div className="px-6 py-4 border-b">
          <div className="flex items-center gap-3">
            <span className="text-3xl">🎉</span>
            <div>
              <h2 className="text-lg font-bold text-gray-800">סגירה! — {lead.name}</h2>
              <p className="text-sm text-gray-500">בחר מוצר ופרטי עסקה לקליטת הלקוח</p>
            </div>
          </div>
        </div>
        <div className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">מוצר שנרכש *</label>
            {activeProducts.length === 0 ? (
              <p className="text-sm text-red-500">אין מוצרים פעילים — הוסף מוצר בהגדרות</p>
            ) : (
              <select value={productId} onChange={e => handleProductChange(e.target.value)}
                className="border border-gray-300 rounded-lg px-3 py-2 text-sm w-full focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white">
                {activeProducts.map(p => (
                  <option key={p.id} value={p.id}>{p.name} — ₪{p.price.toLocaleString('he-IL')}</option>
                ))}
              </select>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">ערך עסקה (₪)</label>
            <input type="number" value={dealValue} onChange={e => setDealValue(e.target.value)} min={0}
              className="border border-gray-300 rounded-lg px-3 py-2 text-sm w-full focus:outline-none focus:ring-2 focus:ring-blue-400" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">אחראי קליטה</label>
            <select value={assignedTo} onChange={e => setAssignedTo(e.target.value)}
              className="border border-gray-300 rounded-lg px-3 py-2 text-sm w-full focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white">
              {state.users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
          {selectedProduct && selectedProduct.onboardingSteps.length > 0 && (
            <div className="bg-blue-50 rounded-xl p-3 border border-blue-200">
              <p className="text-xs font-medium text-blue-700 mb-2">{selectedProduct.onboardingSteps.length} שלבי קליטה יפתחו אוטומטית:</p>
              {[...selectedProduct.onboardingSteps].sort((a, b) => a.order - b.order).slice(0, 4).map(s => (
                <p key={s.id} className="text-xs text-blue-600">• {s.title}</p>
              ))}
              {selectedProduct.onboardingSteps.length > 4 && (
                <p className="text-xs text-blue-400">ועוד {selectedProduct.onboardingSteps.length - 4}...</p>
              )}
            </div>
          )}
        </div>
        <div className="px-6 pb-5 flex gap-3 justify-end">
          <button onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
            ביטול
          </button>
          <button onClick={() => onConfirm(productId, Number(dealValue) || 0, assignedTo)}
            disabled={!productId || activeProducts.length === 0}
            className="px-4 py-2 text-sm font-medium bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50 transition-colors">
            🎓 קלוט לקוח
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Nav Button ───────────────────────────────────────────────────────────────

function NavButton({ icon, label, active, onClick, badge }: {
  icon: string; label: string; active: boolean; onClick: () => void; badge: number;
}) {
  return (
    <button onClick={onClick} aria-current={active ? 'page' : undefined} title={label}
      className={`relative brand-nav-btn flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer select-none ${active ? 'brand-nav-active text-amber-100' : 'text-white/75 hover:text-white hover:bg-white/10'}`}>
      <span className="text-sm">{icon}</span>
      <span className="hidden md:inline">{label}</span>
      {badge > 0 && (
        <span className="absolute -top-1 -right-1 bg-gradient-to-tr from-amber-500 to-amber-300 text-black text-[10px] font-extrabold rounded-full min-w-4 h-4 px-1 flex items-center justify-center shadow-md animate-pulse">
          {badge > 9 ? '9+' : badge}
        </span>
      )}
    </button>
  );
}

// ─── User Badge (מחליף את UserSwitcher — ללא אפשרות החלפת משתמש) ─────────────

function UserBadge({ state }: { state: AppState }) {
  const current = state.users.find(u => u.id === state.currentUserId);

  async function handleLogout() {
    await supabase.auth.signOut();
    // onAuthStateChange ב-App() מגיב אוטומטית ומציג את LoginScreen
  }

  return (
    <div className="flex items-center gap-1.5 sm:gap-2">
      <div className="flex items-center gap-2 px-2.5 py-1 rounded-xl bg-black/15 backdrop-blur-xs border border-white/10 text-white shadow-2xs">
        <div className="w-7 h-7 rounded-full bg-gradient-to-tr from-amber-500/40 to-white/30 border border-amber-300/50 flex items-center justify-center text-xs font-extrabold text-amber-100 shadow-xs">
          {current?.name ? current.name.charAt(0) : '👤'}
        </div>
        <div className="hidden sm:block text-right">
          <p className="text-xs font-bold leading-none text-amber-100">{current?.name}</p>
          <p className="text-[10px] text-amber-200/60 leading-none mt-1">
            {state.currentUserRole === 'admin' ? '👑 ' : '💼 '}
            {isRole(state.currentUserRole) ? ROLE_LABELS[state.currentUserRole] : 'ללא תפקיד'}
          </p>
        </div>
      </div>
      <button
        onClick={handleLogout}
        title="יציאה מהמערכת"
        className="text-white/70 hover:text-amber-200 hover:bg-white/10 text-xs px-2.5 py-1.5 rounded-xl transition-all cursor-pointer select-none"
      >
        יציאה
      </button>
    </div>
  );
}

// ─── App ──────────────────────────────────────────────────────────────────────

export default function App() {
  // ── Auth state ────────────────────────────────────────────────────────────
  const [session, setSession]               = useState<Session | null>(null);
  const [authLoading, setAuthLoading]       = useState(true);
  const [authNotice, setAuthNotice]         = useState('');

  // זיהוי שחזור סיסמא מה-URL באופן מיידי (לפני שה-events מגיעים)
  // תומך בזרימת implicit (#type=recovery) וגם PKCE (?type=recovery)
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(() => {
    const hashType   = new URLSearchParams(window.location.hash.slice(1)).get('type');
    const searchType = new URLSearchParams(window.location.search).get('type');
    return hashType === 'recovery' || searchType === 'recovery';
  });

  useEffect(() => {
    // בדיקת session קיים בטעינה
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setAuthLoading(false);
    });

    // האזנה לשינויים — login / logout / token refresh / password recovery
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      } else if (event === 'SIGNED_OUT') {
        // רק בהתנתקות מנקים את דגל השחזור (לא ב-SIGNED_IN שנוצר מה-recovery)
        setIsPasswordRecovery(false);
      }
      setSession(session);
    });

    return () => subscription.unsubscribe();
  }, []);

  // ── CRM state ─────────────────────────────────────────────────────────────
  const [state, setState]                     = useState<AppState>(SEED_STATE);
  const [activeTab, setActiveTab]             = useState('home');
  const [pendingOnboarding, setPendingOnboarding] = useState<Lead | null>(null);
  const [loading, setLoading]                 = useState(true);
  const [viewAsId, setViewAsId]               = useState<string | null>(null);
  const [toast, setToast]                     = useState('');
  const [saveStatus, setSaveStatus]           = useState<'saved' | 'saving' | 'error'>('saved');

  // סנכרון — ראו flushSave / refreshFromServer
  const syncedRef            = useRef<AppState | null>(null);
  const latestRef            = useRef<AppState>(SEED_STATE);
  const savingRef            = useRef(false);
  const saveEpochRef         = useRef(0);
  const saveTimerRef         = useRef<number | undefined>(undefined);
  const needsHardRefreshRef  = useRef(false);

  // טעינה ראשונית מ-API (רק כשיש session)
  const didLoad = useRef(false);
  useEffect(() => {
    if (!session || didLoad.current) return;
    didLoad.current = true;
    apiLoadState()
      .then(data => {
        setAuthNotice('');
        if (data) {
          const loaded = mergeState(data as Partial<AppState>);
          syncedRef.current = snapshot(loaded);
          latestRef.current = loaded;
          setState(loaded);
        } else {
          // הפעלה ראשונה — אין כלום בשרת, אז כל ה-seed ייחשב כשינוי וישמר
          syncedRef.current = emptyBase(SEED_STATE);
          // התפקיד לא מגיע עם state ריק — שואלים את השרת בנפרד
          void apiGetCurrentUser().then(me => {
            if (me) setState(s => ({ ...s, currentUserId: me.crm_user_id, currentUserRole: me.role }));
          });
        }
      })
      .catch(async err => {
        console.error('CRM: failed to load state', err);
        const status = (err as Error & { status?: number }).status;
        if (status === 401) {
          setAuthNotice('המשתמש הזה עדיין לא אושר על ידי מנהל. אחרי שהמנהל יוסיף את המייל שלך במסך המשתמשים, תוכל להיכנס.');
          await supabase.auth.signOut();
        } else if (status === 403) {
          setAuthNotice('אין לך הרשאות במערכת. פנה למנהל.');
          await supabase.auth.signOut();
        }
      })
      .finally(() => setLoading(false));
  }, [session]);

  // איפוס כשמשתמש מתנתק
  useEffect(() => {
    if (!session) {
      setState(SEED_STATE);
      setLoading(true);
      didLoad.current = false;
      syncedRef.current = null;
    }
  }, [session]);

  // ── סנכרון: שמירת שינויים בלבד + רענון תקופתי (ראו src/sync.ts) ──────────
  // syncedRef = מה שהשרת יודע. שומרים רק את ההפרש בינו לבין ה-state,
  // ומושכים שינויים של משתמשים אחרים כל 10 שניות ובחזרה ללשונית.
  latestRef.current = state;

  const flushSave = useCallback(async () => {
    if (savingRef.current || !syncedRef.current) return;
    const cur = latestRef.current;
    const patch = diffState(syncedRef.current, cur);
    if (isEmptyPatch(patch)) { setSaveStatus('saved'); return; }
    savingRef.current = true;
    setSaveStatus('saving');
    try {
      await apiSavePatch(patch);
      syncedRef.current = snapshot(cur);
      saveEpochRef.current++;
      setSaveStatus('saved');
      if (patch.marketingDeletedWeeks?.length) setState(s => ({ ...s, marketingDeletedWeeks: [] }));
    } catch (err) {
      console.error('[CRM] save FAILED:', err);
      setSaveStatus('error');
      const status = err instanceof SaveError ? err.status : 0;
      if (status >= 400 && status < 500 && status !== 401 && status !== 429) {
        // השרת דחה את השינוי (למשל הרשאות) — לא מנסים שוב; טוענים מחדש את מצב השרת
        syncedRef.current = snapshot(cur);
        needsHardRefreshRef.current = true;
      }
    } finally {
      savingRef.current = false;
    }
    if (needsHardRefreshRef.current) { void refreshFromServer(); return; }
    // שינויים שנוספו בזמן השמירה, או ניסיון חוזר אחרי שגיאת רשת
    if (syncedRef.current && !isEmptyPatch(diffState(syncedRef.current, latestRef.current))) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => { void flushSave(); }, 3000);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshFromServer = useCallback(async () => {
    if (savingRef.current || !syncedRef.current) return;
    const epoch = saveEpochRef.current;
    let data: unknown;
    try { data = await apiLoadState(); } catch (err) { console.error('[CRM] refresh FAILED:', err); return; }
    // שמירה שהתחילה בזמן הטעינה — התשובה עלולה להיות ישנה, נחכה לרענון הבא
    if (!data || savingRef.current || epoch !== saveEpochRef.current || !syncedRef.current) return;
    const server = mergeState(data as Partial<AppState>);
    const hard = needsHardRefreshRef.current;
    needsHardRefreshRef.current = false;
    const next = hard ? server : rebase(server, syncedRef.current, latestRef.current);
    syncedRef.current = snapshot(server);
    latestRef.current = next;
    setState(next);
  }, []);

  // שמירה (debounce קצר) בכל שינוי state
  useEffect(() => {
    if (loading || !session) return;
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => { void flushSave(); }, 400);
  }, [state, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // רענון תקופתי + בחזרה ללשונית
  useEffect(() => {
    if (loading || !session) return;
    const tick = () => { if (!document.hidden) void refreshFromServer(); };
    const id = window.setInterval(tick, 10000);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [loading, session, refreshFromServer]);

  // אזהרה לפני סגירה כשיש שינויים שעוד לא נשמרו
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (syncedRef.current && !isEmptyPatch(diffState(syncedRef.current, latestRef.current))) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Run no_activity automations on mount
  useEffect(() => {
    if (loading) return;
    const now = Date.now();
    const newTasks: Task[] = [];
    state.leads.forEach(lead => {
      if (!lead.lastActivityAt) return;
      const daysIdle = (now - new Date(lead.lastActivityAt).getTime()) / 86400000;
      state.automationRules
        .filter(r => r.active && r.triggerType === 'no_activity' && r.actionType === 'create_task')
        .forEach(r => {
          if (daysIdle < (r.triggerDaysIdle ?? 3)) return;
          const alreadyExists = state.tasks.some(t =>
            t.lead_id === lead.id && t.note === (r.actionTaskNote ?? '') && t.due_date === TODAY
          );
          if (!alreadyExists) {
            newTasks.push({
              id: uid(), lead_id: lead.id, due_date: TODAY,
              note: r.actionTaskNote ?? `פולואפ — ${lead.name}`,
              assigned_to: lead.assigned_to, done: false, type: 'call',
            });
          }
        });
    });
    if (newTasks.length > 0) setState(s => ({ ...s, tasks: [...s.tasks, ...newTasks] }));
  }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Automation runner
  function runAutomations(
    trigger:
      | { type: 'status_change'; fromStatus: string; toStatus: string; lead: Lead }
      | { type: 'new_lead'; lead: Lead },
    currentState: AppState
  ): Task[] {
    const newTasks: Task[] = [];
    currentState.automationRules.filter(r => r.active).forEach(r => {
      let match = false;
      if (r.triggerType === 'status_change' && trigger.type === 'status_change') {
        match = (!r.triggerFromStatus || r.triggerFromStatus === trigger.fromStatus)
             && (!r.triggerToStatus   || r.triggerToStatus   === trigger.toStatus);
      }
      if (r.triggerType === 'new_lead' && trigger.type === 'new_lead') match = true;
      if (!match || r.actionType !== 'create_task') return;
      const dueDate = new Date(Date.now() + (r.actionTaskDaysOffset ?? 0) * 86400000).toISOString().split('T')[0];
      newTasks.push({
        id: uid(), lead_id: trigger.lead.id, due_date: dueDate,
        note: r.actionTaskNote ?? `פעולה אוטומטית — ${trigger.lead.name}`,
        assigned_to: trigger.lead.assigned_to, done: false, type: 'call',
      });
    });
    return newTasks;
  }

  // ── Lead handlers ──────────────────────────────────────────────────────────

  const handleAddLead = useCallback((lead: Lead) => {
    setState(s => {
      const newTasks = runAutomations({ type: 'new_lead', lead }, s);
      return { ...s, leads: [...s.leads, lead], tasks: [...s.tasks, ...newTasks] };
    });
  }, []);

  const handleBulkUpdateLeads = useCallback((ids: string[], updates: Partial<Lead>) => {
    setState(s => {
      let newTasks: Task[] = [];
      const updatedLeads = s.leads.map(l => {
        if (!ids.includes(l.id)) return l;
        const updated: Lead = {
          ...l, ...updates,
          score: calcScore({ ...l, ...updates }, s.activities, s.tasks),
          updated_at: new Date().toISOString(),
        };
        if (updates.status && updates.status !== l.status) {
          newTasks = [...newTasks, ...runAutomations({ type: 'status_change', fromStatus: l.status, toStatus: updates.status, lead: updated }, s)];
        }
        return updated;
      });
      return { ...s, leads: updatedLeads, tasks: [...s.tasks, ...newTasks] };
    });
  }, []);

  const handleBulkAddLeads = useCallback((leads: Lead[], newCustomFields: CustomField[] = []) => {
    setState(s => {
      let newTasks: Task[] = [];
      leads.forEach(lead => {
        newTasks = [...newTasks, ...runAutomations({ type: 'new_lead', lead }, s)];
      });
      const mergedCFs = [
        ...s.customFields,
        ...newCustomFields.filter(ncf => !s.customFields.some(cf => cf.name === ncf.name)),
      ];
      return { ...s, leads: [...s.leads, ...leads], tasks: [...s.tasks, ...newTasks], customFields: mergedCFs };
    });
  }, []);

  const handleBulkDeleteLeads = useCallback((ids: string[]) => {
    setState(s => ({
      ...s,
      leads:      s.leads.filter(l => !ids.includes(l.id)),
      activities: s.activities.filter(a => !ids.includes(a.lead_id)),
      tasks:      s.tasks.filter(t => !t.lead_id || !ids.includes(t.lead_id)),
    }));
  }, []);

  const handleUpdateLead = useCallback((id: string, updates: Partial<Lead>) => {
    setState(s => {
      const existing = s.leads.find(l => l.id === id);
      if (!existing) return s;
      const updated: Lead = {
        ...existing, ...updates,
        score: calcScore({ ...existing, ...updates }, s.activities, s.tasks),
        updated_at: new Date().toISOString(),
      };
      let newTasks: Task[] = [];
      if (updates.status && updates.status !== existing.status) {
        newTasks = runAutomations({ type: 'status_change', fromStatus: existing.status, toStatus: updates.status, lead: updated }, s);
        const wonStatus = s.statuses.find(st => st.id === updates.status);
        if (wonStatus?.isWon) {
          setTimeout(() => setPendingOnboarding(updated), 50);
        }
      }
      return { ...s, leads: s.leads.map(l => l.id === id ? updated : l), tasks: [...s.tasks, ...newTasks] };
    });
  }, []);

  const handleDeleteLead = useCallback((id: string) => {
    setState(s => ({
      ...s,
      leads: s.leads.filter(l => l.id !== id),
      activities: s.activities.filter(a => a.lead_id !== id),
      tasks: s.tasks.filter(t => t.lead_id !== id),
    }));
  }, []);

  // ── Activity handlers ──────────────────────────────────────────────────────

  const handleAddActivity = useCallback((activity: Activity) => {
    setState(s => ({
      ...s,
      activities: [...s.activities, activity],
      leads: s.leads.map(l =>
        l.id === activity.lead_id
          ? { ...l, lastActivityAt: activity.date, updated_at: new Date().toISOString() }
          : l
      ),
    }));
  }, []);

  const handleDeleteActivity = useCallback((id: string) => {
    setState(s => ({ ...s, activities: s.activities.filter(a => a.id !== id) }));
  }, []);

  // ── Task handlers ──────────────────────────────────────────────────────────

  const handleAddTask    = useCallback((task: Task) => setState(s => ({ ...s, tasks: [...s.tasks, task] })), []);
  const handleUpdateTask = useCallback((id: string, updates: Partial<Task>) =>
    setState(s => ({ ...s, tasks: s.tasks.map(t => t.id === id ? { ...t, ...updates } : t) })), []);
  const handleDeleteTask = useCallback((id: string) =>
    setState(s => ({ ...s, tasks: s.tasks.filter(t => t.id !== id) })), []);

  // ── Product handlers ───────────────────────────────────────────────────────

  const handleSaveProduct  = useCallback((product: Product) =>
    setState(s => ({
      ...s,
      products: s.products.some(p => p.id === product.id)
        ? s.products.map(p => p.id === product.id ? product : p)
        : [...s.products, product],
    })), []);
  const handleDeleteProduct = useCallback((id: string) =>
    setState(s => ({ ...s, products: s.products.filter(p => p.id !== id) })), []);

  // ── Client handlers ────────────────────────────────────────────────────────

  const handleSaveClient = useCallback((client: Client) =>
    setState(s => ({
      ...s,
      clients: s.clients.some(c => c.id === client.id)
        ? s.clients.map(c => c.id === client.id ? client : c)
        : [...s.clients, client],
    })), []);

  const handleConfirmOnboarding = useCallback((productId: string, dealValue: number, assignedTo: string) => {
    if (!pendingOnboarding) return;
    const lead = pendingOnboarding;
    const newClient: Client = {
      id: uid(), leadId: lead.id, productId, dealValue,
      closedAt: new Date().toISOString(), assignedTo,
      onboardingProgress: {}, customSteps: [],
    };
    setState(s => ({
      ...s,
      clients: [...s.clients, newClient],
      leads: s.leads.map(l => l.id === lead.id ? { ...l, dealValue } : l),
    }));
    setPendingOnboarding(null);
    // מי שיש לו לשונית קליטה עובר אליה; נציג נשאר בלידים — המזכירות קולטת
    if (tabsFor(latestRef.current.currentUserRole).includes('clients')) {
      setActiveTab('clients');
    } else {
      setToast('הלקוח הועבר לקליטה ✓');
      window.setTimeout(() => setToast(''), 4000);
    }
  }, [pendingOnboarding]);

  // ── Meetings handlers ─────────────────────────────────────────────────────

  /** שמירת פגישה. "התקיימה" בפעם הראשונה → נרשמת פעילות בתיק הליד; ואם ביקשו — נוצרת משימת המשך */
  const handleSaveMeeting = useCallback((meeting: Meeting, followUp: FollowUpDraft | null) => {
    setState(s => {
      const prev = s.meetings.find(x => x.id === meeting.id);
      let m = meeting;
      const tasks = [...s.tasks];
      let activities = s.activities;
      let leads = s.leads;
      if (followUp && !m.followUpTaskId) {
        const task: Task = {
          id: uid(), lead_id: m.leadId, due_date: followUp.date, note: followUp.note,
          assigned_to: s.currentUserId, done: false, type: 'call',
        };
        tasks.push(task);
        m = { ...m, followUpTaskId: task.id };
      }
      if (m.status === 'held' && prev?.status !== 'held') {
        const type = s.products.find(p => p.id === m.productId)?.name;
        const now = new Date().toISOString();
        activities = [...activities, {
          id: uid(), lead_id: m.leadId, date: now, created_by: s.currentUserId, type: 'meeting',
          note: `פגישה התקיימה${type ? ` (${type})` : ''}${m.summary ? `: ${m.summary}` : ''}`,
        }];
        leads = leads.map(l => l.id === m.leadId ? { ...l, lastActivityAt: now, updated_at: now } : l);
      }
      const meetings = prev ? s.meetings.map(x => x.id === m.id ? m : x) : [...s.meetings, m];
      return { ...s, meetings, tasks, activities, leads };
    });
  }, []);

  const handleDeleteMeeting = useCallback((id: string) =>
    setState(s => ({ ...s, meetings: s.meetings.filter(m => m.id !== id) })), []);

  /** איש קשר חדש מתוך טופס הפגישה — נשמר כליד רגיל, משויך למי שיצר אותו */
  const handleQuickLead = useCallback((name: string, phone: string, email: string): string => {
    const s = latestRef.current;
    const first = [...s.statuses].filter(st => !st.isFinal).sort((a, b) => a.order - b.order)[0] ?? s.statuses[0];
    const now = new Date().toISOString();
    const lead: Lead = {
      id: uid(), name, phone, email: email || undefined, source: '', profession: '', audience_type: '', program: '',
      interestedIn: [], status: first?.id ?? 'new', assigned_to: s.currentUserId, created_at: now, updated_at: now,
      custom_fields: {}, score: 50, lastActivityAt: now,
    };
    handleAddLead(lead);
    return lead.id;
  }, [handleAddLead]);

  const handleSetLabel = useCallback((key: string, value: string) =>
    setState(s => ({ ...s, labels: { ...s.labels, [key]: value } })), []);

  // ── Pinned notes handlers ──────────────────────────────────────────────────

  const handleAddNote    = useCallback((note: PinnedNote) => setState(s => ({ ...s, pinnedNotes: [...s.pinnedNotes, note] })), []);
  const handleDeleteNote = useCallback((id: string) => setState(s => ({ ...s, pinnedNotes: s.pinnedNotes.filter(n => n.id !== id) })), []);
  const handleUpdateNote = useCallback((id: string, updates: Partial<PinnedNote>) =>
    setState(s => ({ ...s, pinnedNotes: s.pinnedNotes.map(n => n.id === id ? { ...n, ...updates } : n) })), []);

  // ── Chat handlers ──────────────────────────────────────────────────────────

  const handleSendMessage = useCallback((msg: ChatMessage) => setState(s => ({ ...s, chatMessages: [...s.chatMessages, msg] })), []);
  const handleMarkRead    = useCallback((msgId: string, userId: string) =>
    setState(s => ({
      ...s,
      chatMessages: s.chatMessages.map(m =>
        m.id === msgId && !m.readBy.includes(userId) ? { ...m, readBy: [...m.readBy, userId] } : m
      ),
    })), []);

  // ── Courses handlers ──────────────────────────────────────────────────────

  const handleAddCourse = useCallback((course: Course) =>
    setState(s => ({ ...s, courses: [...s.courses, course] })), []);

  const handleUpdateCourse = useCallback((id: string, updates: Partial<Course>) =>
    setState(s => ({ ...s, courses: s.courses.map(c => c.id === id ? { ...c, ...updates } : c) })), []);

  const handleDeleteCourse = useCallback((id: string) =>
    setState(s => ({
      ...s,
      courses:      s.courses.filter(c => c.id !== id),
      lessons:      s.lessons.filter(l => l.courseId !== id),
      contentItems: s.contentItems.filter(ci => !s.lessons.filter(l => l.courseId === id).map(l => l.id).includes(ci.lessonId)),
    })), []);

  const handleAddLesson = useCallback((lesson: Lesson) =>
    setState(s => ({ ...s, lessons: [...s.lessons, lesson] })), []);

  const handleUpdateLesson = useCallback((id: string, updates: Partial<Lesson>) =>
    setState(s => ({ ...s, lessons: s.lessons.map(l => l.id === id ? { ...l, ...updates } : l) })), []);

  const handleDeleteLesson = useCallback((id: string) =>
    setState(s => ({
      ...s,
      lessons:      s.lessons.filter(l => l.id !== id),
      contentItems: s.contentItems.filter(ci => ci.lessonId !== id),
    })), []);

  const handleAddContentItem = useCallback((item: ContentItem) =>
    setState(s => ({ ...s, contentItems: [...s.contentItems, item] })), []);

  const handleUpdateContentItem = useCallback((id: string, updates: Partial<ContentItem>) =>
    setState(s => ({ ...s, contentItems: s.contentItems.map(ci => ci.id === id ? { ...ci, ...updates } : ci) })), []);

  const handleDeleteContentItem = useCallback((id: string) =>
    setState(s => ({ ...s, contentItems: s.contentItems.filter(ci => ci.id !== id) })), []);

  // ── Full state update for settings ────────────────────────────────────────

  const handleUpdateState = useCallback((newState: AppState) => setState(newState), []);

  // ── Nav config ────────────────────────────────────────────────────────────

  const getLabel = (key: string) => getL(key, state.labels);

  const NAV_TABS = [
    { id: 'home',     icon: '🏠', defaultLabel: 'ראשי'    },
    { id: 'meetings', icon: '📅', defaultLabel: 'פגישות'  },
    { id: 'leads',    icon: '👤', defaultLabel: 'לידים'   },
    { id: 'clients',  icon: '🎓', defaultLabel: 'קליטה'   },
    { id: 'products', icon: '📦', defaultLabel: 'מוצרים'  },
    { id: 'tasks',    icon: '✅', defaultLabel: 'משימות'  },
    { id: 'data',     icon: '📊', defaultLabel: 'דשבורד'  },
    { id: 'chat',     icon: '💬', defaultLabel: "צ'אט"    },
    { id: 'courses',   icon: '📚', defaultLabel: 'קורסים'  },
    { id: 'marketing', icon: '📣', defaultLabel: 'שיווק'   },
    { id: 'finance',   icon: '💰', defaultLabel: 'פיננסים' },
    { id: 'settings',  icon: '⚙️', defaultLabel: 'הגדרות'  },
  ];

  // המשתמש הנוכחי (או המשתמש הנצפה במצב view-as).
  // התפקיד של המשתמש המחובר מגיע מהשרת; ב"צפה כ..." — התפקיד של המשתמש הנצפה.
  const navUserId = viewAsId ?? state.currentUserId;
  const navUser   = state.users.find(u => u.id === navUserId);
  const navRole   = viewAsId ? navUser?.role : state.currentUserRole;
  const navPerms  = permsFor(navRole);
  const allowedTabIds: string[] = tabsFor(navRole, navUser?.allowedTabs);

  const visibleTabs = [...state.navConfig]
    .filter(t => t.visible)
    .sort((a, b) => a.order - b.order)
    .map(t => NAV_TABS.find(n => n.id === t.id))
    .filter((t): t is typeof NAV_TABS[0] => !!t)
    .filter(t => allowedTabIds.includes(t.id));

  // לשונית שלא מותרת לא מוצגת בכלל — גם אם הגיעו אליה מקישור פנימי
  const shownTab = visibleTabs.some(t => t.id === activeTab) ? activeTab : (visibleTabs[0]?.id ?? '');

  // התפריט: שכבה משותפת + מחלקות. מחלקה מוצגת רק אם התפקיד רואה לפחות תת-מחלקה אחת שלה.
  const tabById  = (id: string) => visibleTabs.find(t => t.id === id);
  const navShared = visibleTabs.filter(t => (SHARED_TABS as string[]).includes(t.id));
  const navDepts  = DEPARTMENTS
    .map(d => ({ ...d, sections: d.tabs.map(tabById).filter((t): t is typeof NAV_TABS[0] => !!t) }))
    .filter(d => d.sections.length > 0);
  const activeDept = navDepts.find(d => d.sections.some(t => t.id === shownTab));
  const canOpenSettings = !!tabById('settings');
  const tabLabel = (tab: typeof NAV_TABS[0]) => {
    const custom = getLabel(`tab.${tab.id}`);
    return custom === `tab.${tab.id}` ? tab.defaultLabel : custom;
  };

  // לקוחות חדשים שעוד לא התחילו קליטה — מונה על לשונית הקליטה
  const newClients = state.clients.filter(c => !Object.values(c.onboardingProgress ?? {}).some(Boolean)).length;

  const unreadChat = state.chatMessages.filter(m =>
    m.fromUserId !== state.currentUserId && !m.readBy.includes(state.currentUserId)
  ).length;

  const todayIL = israelToday();
  const todaysMeetings = state.meetings.filter(m => m.date === todayIL && m.status === 'scheduled').length;

  const overdueTasks = state.tasks.filter(t =>
    !t.done && t.due_date < TODAY && t.assigned_to === state.currentUserId
  ).length;

  // ── Render ────────────────────────────────────────────────────────────────

  // בדיקת auth ראשונית
  if (authLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-700 to-indigo-700 flex items-center justify-center" dir="rtl">
        <div className="text-center text-white">
          <div className="text-5xl mb-4 animate-bounce">⚡</div>
          <p className="text-xl font-bold mb-1">מערכת CRM</p>
          <p className="text-sm opacity-70">מאמת...</p>
        </div>
      </div>
    );
  }

  // מסך איפוס סיסמא — מגיע מקישור במייל
  if (isPasswordRecovery) {
    return <ResetPasswordScreen onDone={() => setIsPasswordRecovery(false)} />;
  }

  // אין session — מציג מסך כניסה
  if (!session) {
    return <LoginScreen initialMessage={authNotice} />;
  }

  // טעינת נתונים ראשונית
  if (loading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-700 to-indigo-700 flex items-center justify-center" dir="rtl">
        <div className="text-center text-white">
          <div className="text-5xl mb-4 animate-bounce">⚡</div>
          <p className="text-xl font-bold mb-1">מערכת CRM</p>
          <p className="text-sm opacity-70">טוען נתונים...</p>
        </div>
      </div>
    );
  }

  // תפקיד לא מוכר — לא רואה כלום (גם אם השרת היה מחזיר משהו)
  if (!permsFor(state.currentUserRole)) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-700 to-indigo-700 flex items-center justify-center p-4" dir="rtl">
        <div className="bg-white rounded-2xl shadow-2xl p-8 text-center space-y-4 max-w-sm">
          <div className="text-5xl">🔒</div>
          <p className="text-gray-800 font-semibold">אין לך הרשאות במערכת</p>
          <p className="text-gray-500 text-sm">פנה למנהל כדי שיגדיר לך תפקיד.</p>
          <button onClick={() => supabase.auth.signOut()} className="text-blue-600 text-sm font-medium hover:underline">יציאה</button>
        </div>
      </div>
    );
  }

  // כשהמנהל צופה כמשתמש אחר — state מסונן לפי המשתמש הנצפה (לא לשמירה)
  const effectiveState = viewAsId ? { ...state, currentUserId: viewAsId, currentUserRole: navRole } : state;

  return (
    <div className="min-h-screen bg-gray-100 text-right" dir="rtl">
      {/* Sticky top wrapper: view-as banner + header */}
      <div className="sticky top-0 z-40">
        {viewAsId && (
          <div className="bg-amber-100 border-b border-amber-300 px-4 py-2 flex items-center gap-3" dir="rtl">
            <span className="text-amber-800 font-semibold text-sm">
              👁️ צופה כ: {state.users.find(u => u.id === viewAsId)?.name}
            </span>
            <span className="text-amber-600 text-xs">(מצב צפייה — הנתונים מסוננים כמשתמש זה)</span>
            <button
              onClick={() => { setViewAsId(null); setActiveTab('settings'); }}
              className="mr-auto text-xs bg-amber-600 text-white px-3 py-1 rounded-lg hover:bg-amber-700 transition-colors">
              ✕ חזור לתצוגת מנהל
            </button>
          </div>
        )}

      {/* Header */}
      <header className="brand-glass-header text-white transition-all">
        <div className="max-w-screen-2xl mx-auto px-4 py-2.5 flex items-center gap-3">
          <div className="flex items-center gap-2 ml-2 shrink-0 select-none">
            <span className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-500/30 to-amber-200/20 border border-amber-300/40 flex items-center justify-center text-sm shadow-xs">
              ⚡
            </span>
            <h1 className="text-base font-extrabold tracking-wide text-white drop-shadow-xs">
              {getLabel('app.title')}
            </h1>
          </div>
          <nav className="flex-1 flex items-center gap-1 overflow-x-auto scrollbar-hide py-0.5">
            {navShared.map(tab => (
              <NavButton key={tab.id} icon={tab.icon} label={tabLabel(tab)}
                active={shownTab === tab.id} onClick={() => setActiveTab(tab.id)}
                badge={tab.id === 'chat' ? unreadChat : tab.id === 'tasks' ? overdueTasks : tab.id === 'meetings' ? todaysMeetings : 0} />
            ))}
            {navDepts.length > 0 && <span className="w-px h-5 bg-white/25 mx-1.5 shrink-0" aria-hidden="true" />}
            {navDepts.map(dept => (
              <NavButton key={dept.id} icon={dept.icon} label={dept.label}
                active={activeDept?.id === dept.id} onClick={() => setActiveTab(dept.sections[0].id)}
                badge={dept.sections.some(t => t.id === 'clients') ? newClients : 0} />
            ))}
          </nav>
          {/* UserBadge */}
          <span className="text-[11px] text-white/70 whitespace-nowrap" title={saveStatus === 'error' ? 'השמירה נכשלה — ננסה שוב אוטומטית' : undefined}>
            {saveStatus === 'saving' ? 'שומר…' : saveStatus === 'error' ? '⚠️ לא נשמר' : '✓ נשמר'}
          </span>
          {canOpenSettings && (
            <button onClick={() => setActiveTab('settings')} title="הגדרות" aria-label="הגדרות"
              className={`brand-nav-btn px-2 py-1.5 text-sm cursor-pointer select-none shrink-0 ${shownTab === 'settings' ? 'brand-nav-active' : 'hover:bg-white/10'}`}>
              ⚙️
            </button>
          )}
          <UserBadge state={state} />
        </div>
        {/* תתי המחלקה — רק למחלקה שיש בה יותר מאחת שהתפקיד רואה */}
        {activeDept && activeDept.sections.length > 1 && (
          <div className="max-w-screen-2xl mx-auto px-4 pb-2 flex items-center gap-1 overflow-x-auto scrollbar-hide">
            {activeDept.sections.map(tab => (
              <NavButton key={tab.id} icon={tab.icon} label={tabLabel(tab)}
                active={shownTab === tab.id} onClick={() => setActiveTab(tab.id)} badge={0} />
            ))}
          </div>
        )}
      </header>
      </div>{/* end sticky top wrapper */}

      {/* Main */}
      <main className="max-w-screen-2xl mx-auto px-4 py-6">
        {shownTab === 'home' && (
          <HomePage
            state={effectiveState}
            onNavigate={setActiveTab}
            onUpdateTask={handleUpdateTask}
            onAddTask={handleAddTask}
            onAddNote={handleAddNote}
            onDeleteNote={handleDeleteNote}
            onUpdateNote={handleUpdateNote}
            showMeetings={allowedTabIds.includes('meetings')}
          />
        )}
        {shownTab === 'meetings' && (
          <MeetingsView
            state={effectiveState}
            onSaveMeeting={handleSaveMeeting}
            onDeleteMeeting={handleDeleteMeeting}
            onCreateLead={handleQuickLead}
            onSaveClient={handleSaveClient}
            onUpdateTask={handleUpdateTask}
            onSetLabel={handleSetLabel}
          />
        )}
        {shownTab === 'leads' && (
          <LeadsView
            state={effectiveState}
            onAddLead={handleAddLead}
            onBulkAddLeads={handleBulkAddLeads}
            onBulkUpdateLeads={handleBulkUpdateLeads}
            onBulkDeleteLeads={handleBulkDeleteLeads}
            onUpdateLead={handleUpdateLead}
            onDeleteLead={handleDeleteLead}
            onAddActivity={handleAddActivity}
            onDeleteActivity={handleDeleteActivity}
            onAddTask={handleAddTask}
            onUpdateTask={handleUpdateTask}
            onDeleteTask={handleDeleteTask}
          />
        )}
        {shownTab === 'clients' && (
          <ClientsView state={effectiveState} onSaveClient={handleSaveClient} />
        )}
        {shownTab === 'products' && (
          <ProductsView state={effectiveState} onSaveProduct={handleSaveProduct} onDeleteProduct={handleDeleteProduct} canEdit={!!navPerms?.editProducts} />
        )}
        {shownTab === 'tasks' && (
          <TasksView
            state={effectiveState}
            onAddTask={handleAddTask}
            onUpdateTask={handleUpdateTask}
            onDeleteTask={handleDeleteTask}
          />
        )}
        {shownTab === 'data'     && <DataView      state={effectiveState} />}
        {shownTab === 'chat'     && <ChatView      state={effectiveState} onSendMessage={handleSendMessage} onMarkRead={handleMarkRead} />}
        {shownTab === 'courses'  && (
          <Suspense fallback={
            <div className="flex items-center justify-center h-64 text-indigo-600">
              <span className="animate-pulse text-4xl">📚</span>
            </div>
          }>
            <CoursesView
              state={effectiveState}
              onAddCourse={handleAddCourse}
              onUpdateCourse={handleUpdateCourse}
              onDeleteCourse={handleDeleteCourse}
              onAddLesson={handleAddLesson}
              onUpdateLesson={handleUpdateLesson}
              onDeleteLesson={handleDeleteLesson}
              onAddContentItem={handleAddContentItem}
              onUpdateContentItem={handleUpdateContentItem}
              onDeleteContentItem={handleDeleteContentItem}
              readOnly={!navPerms?.editCourses}
            />
          </Suspense>
        )}
        {shownTab === 'finance' && <FinanceView state={effectiveState} />}
        {shownTab === 'marketing' && <MarketingView state={effectiveState} onUpdate={handleUpdateState} />}
        {shownTab === 'settings' && <SettingsPanel state={state} onUpdate={handleUpdateState} onViewAs={id => { setViewAsId(id); setActiveTab('home'); }} />}
      </main>

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-green-600 text-white text-sm font-semibold px-5 py-3 rounded-xl shadow-lg" dir="rtl" role="status">
          {toast}
        </div>
      )}

      {/* Client onboarding popup */}
      {pendingOnboarding && (
        <ClientOnboardingPopup
          lead={pendingOnboarding}
          state={state}
          onConfirm={handleConfirmOnboarding}
          onCancel={() => setPendingOnboarding(null)}
        />
      )}

    </div>
  );
}
