import { useEffect, useMemo, useState } from 'react';
import { apiListFamilyMembers, type FamilyMember } from '../api';

export default function FamilyMembersView() {
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    apiListFamilyMembers(controller.signal).then(result => {
      if (!controller.signal.aborted) { setMembers(result); setStatus('ready'); }
    }).catch(() => { if (!controller.signal.aborted) setStatus('error'); });
    return () => controller.abort();
  }, [attempt]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return members.filter(m => !term || m.name?.toLowerCase().includes(term) || m.email.includes(term))
      .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, 'he'));
  }, [members, query]);
  const verified = members[0]?.verifiedAt;
  return (
    <section dir="rtl" aria-label="משפחת ביזנסתרפיה">
      <h1 className="text-xl font-bold text-gray-800">משפחת ביזנסתרפיה</h1>
      <p className="mt-1 text-sm text-gray-600">לקוחות עם גישה לקורסי ביזנסתרפיה לפי הייבוא מ־LearnDash. הרשימה אינה רישום עסקאות.</p>
      {verified && <p className="mt-1 text-xs text-gray-500">גישה אומתה ב־{new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem' }).format(new Date(verified))}</p>}
      {status === 'loading' && <p className="py-6" role="status">טוען רשימה…</p>}
      {status === 'error' && <p className="py-6" role="alert">לא ניתן לטעון את הרשימה. <button type="button" className="underline" onClick={() => { setStatus('loading'); setAttempt(a => a + 1); }}>נסה שוב</button></p>}
      {status === 'ready' && <>
        <div className="my-5 flex flex-wrap items-center gap-3">
          <input aria-label="חיפוש לפי שם או אימייל" placeholder="חיפוש לפי שם או אימייל" className="rounded-lg border px-3 py-2" value={query} onChange={e => setQuery(e.target.value)} />
          <span className="text-sm text-gray-600" role="status">{filtered.length} מתוך {members.length} חברים</span>
        </div>
        {filtered.length === 0 ? <p className="py-4 text-gray-600">לא נמצאו חברים להצגה</p> : (
          <div className="overflow-x-auto rounded-2xl border bg-white">
            <table className="w-full text-right text-sm">
              <thead className="bg-gray-50"><tr>
                <th scope="col" className="px-4 py-3">שם</th>
                <th scope="col" className="px-4 py-3">אימייל</th>
                <th scope="col" className="px-4 py-3">רשומה מקושרת ב־CRM</th>
              </tr></thead>
              <tbody>{filtered.map(member => <tr className="border-t" key={member.id}>
                <td className="px-4 py-3">{member.name || 'שם לא הוזן'}</td>
                <td className="px-4 py-3"><bdi>{member.email}</bdi></td>
                <td className="px-4 py-3">{member.linkedInCrm ? 'כן' : '—'}</td>
              </tr>)}</tbody>
            </table>
          </div>
        )}
      </>}
    </section>
  );
}
