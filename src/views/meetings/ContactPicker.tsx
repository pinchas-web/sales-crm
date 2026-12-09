/**
 * בחירת איש קשר: מקלידים שם או טלפון, בוחרים מהרשימה —
 * או מוסיפים איש קשר חדש (שם + טלפון) בלי לצאת מהטופס. הוא נשמר כליד רגיל ב-CRM.
 */
import { useMemo, useRef, useState } from 'react';
import type { Lead } from '../../types';
import { matchLeads } from '../../../api/_lib/meetings';

const digits = (s: string) => s.replace(/\D/g, '');

export default function ContactPicker({ leads, value, onChange, onCreate }: {
  leads: Lead[];
  value: string;
  onChange: (leadId: string) => void;
  /** יוצר ליד חדש ומחזיר את ה-id שלו */
  onCreate: (name: string, phone: string, email: string) => string;
}) {
  const selected = leads.find(l => l.id === value);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [err, setErr] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo(() => matchLeads(leads, query), [leads, query]);

  function pick(id: string) {
    onChange(id);
    setQuery(''); setOpen(false); setAdding(false);
  }

  function startAdd() {
    const q = query.trim();
    const isPhone = digits(q).length >= 6 && digits(q).length >= q.replace(/\s/g, '').length - 2;
    setName(isPhone ? '' : q);
    setPhone(isPhone ? q : '');
    setEmail(''); setErr('');
    setAdding(true); setOpen(false);
  }

  function saveNew() {
    if (!name.trim()) { setErr('צריך שם'); return; }
    if (digits(phone).length < 9) { setErr('צריך טלפון תקין (לפחות 9 ספרות)'); return; }
    const dup = leads.find(l => digits(l.phone) && digits(l.phone) === digits(phone));
    if (dup) { pick(dup.id); return; }
    pick(onCreate(name.trim(), phone.trim(), email.trim()));
  }

  if (selected && !open && !adding) {
    return (
      <div className="flex items-center gap-2 border border-amber-300 bg-amber-50/60 rounded-[12px] px-3 py-2">
        <div className="flex-1 min-w-0">
          <p className="font-bold text-gray-900 truncate">{selected.name}</p>
          <p className="text-sm text-gray-500" dir="ltr" style={{ textAlign: 'right' }}>{selected.phone}</p>
        </div>
        <button type="button" onClick={() => { setOpen(true); setTimeout(() => inputRef.current?.focus(), 0); }}
          className="text-sm font-semibold text-amber-800 hover:underline px-2 py-1">החלפה</button>
      </div>
    );
  }

  if (adding) {
    return (
      <div className="border border-amber-300 rounded-[12px] p-3 space-y-2 bg-amber-50/40">
        <p className="text-sm font-bold text-gray-800">איש קשר חדש</p>
        <input value={name} onChange={e => setName(e.target.value)} placeholder="שם מלא *" autoFocus
          className="border border-gray-300 rounded-[12px] px-3 py-2 text-base w-full bg-white focus:outline-none focus:ring-2 focus:ring-amber-400/50" />
        <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="טלפון *" type="tel" inputMode="tel"
          className="border border-gray-300 rounded-[12px] px-3 py-2 text-base w-full bg-white focus:outline-none focus:ring-2 focus:ring-amber-400/50" />
        <input value={email} onChange={e => setEmail(e.target.value)} placeholder="מייל (לתזכורת במייל, לא חובה)" type="email"
          className="border border-gray-300 rounded-[12px] px-3 py-2 text-base w-full bg-white focus:outline-none focus:ring-2 focus:ring-amber-400/50" />
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={saveNew}
            className="flex-1 bg-[#821828] text-white rounded-[12px] py-2 font-semibold hover:bg-[#5A0F1B]">שמירה ובחירה</button>
          <button type="button" onClick={() => setAdding(false)}
            className="px-4 rounded-[12px] border border-gray-300 text-gray-600 hover:bg-gray-50">ביטול</button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative">
      <input ref={inputRef} value={query} role="combobox" aria-expanded={open} aria-autocomplete="list"
        onChange={e => { setQuery(e.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, results.length)); }
          if (e.key === 'ArrowUp')   { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
          if (e.key === 'Enter')     { e.preventDefault(); if (active < results.length) pick(results[active].id); else startAdd(); }
          if (e.key === 'Escape')    setOpen(false);
        }}
        placeholder="הקלד שם או טלפון…"
        className="border border-gray-300 rounded-[12px] px-3 py-2 text-base w-full bg-white focus:outline-none focus:ring-2 focus:ring-amber-400/50 focus:border-amber-500" />
      {open && (
        <ul role="listbox" className="absolute z-20 inset-x-0 mt-1 bg-white border border-gray-200 rounded-[12px] shadow-lg max-h-64 overflow-y-auto">
          {results.map((l, i) => (
            <li key={l.id} role="option" aria-selected={i === active}
              onMouseDown={e => { e.preventDefault(); pick(l.id); }}
              className={`px-3 py-2 cursor-pointer flex items-center justify-between gap-2 ${i === active ? 'bg-amber-50' : 'hover:bg-gray-50'}`}>
              <span className="font-semibold text-gray-900 truncate">{l.name}</span>
              <span className="text-sm text-gray-500 shrink-0" dir="ltr">{l.phone}</span>
            </li>
          ))}
          {results.length === 0 && <li className="px-3 py-2 text-sm text-gray-500">לא נמצא איש קשר</li>}
          <li role="option" aria-selected={active === results.length}
            onMouseDown={e => { e.preventDefault(); startAdd(); }}
            className={`px-3 py-2 cursor-pointer font-semibold text-[#821828] border-t ${active === results.length ? 'bg-amber-50' : 'hover:bg-gray-50'}`}>
            + איש קשר חדש{query.trim() ? `: ${query.trim()}` : ''}
          </li>
        </ul>
      )}
    </div>
  );
}
