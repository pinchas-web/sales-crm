import { useState } from 'react';
import { apiStartWooConnection, apiUpdateWooProduct } from '../api';
import type { Product } from '../types';
import { ConfirmDialog, Btn, Input } from '../ui';
import { checkoutLink, priceInput, shopProductLink, type WooItem } from '../wooCatalog';

export function WooBuyLink({ product }: { product: Product }) {
  if (!product.active || !product.woo) return null;
  const href = checkoutLink(product.woo);
  if (!href) return null;
  return <a href={href} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex font-semibold text-blue-700 underline" onClick={e => e.stopPropagation()}>לרכישה באתר ↗</a>;
}

export function WooConnectButton({ connected, stale }: { connected: boolean; stale: boolean }) {
  const [link, setLink] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    setMessage('');
    setLink('');
    try {
      const data = await apiStartWooConnection();
      const url = shopProductLink(data.url);
      if (!url || new URL(url).pathname !== '/wc-auth/v1/authorize') throw new Error('כתובת ההרשאה אינה תקינה');
      setLink(url);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'החיבור נכשל');
    } finally { setBusy(false); }
  }
  if (connected) return <p className={stale ? 'text-sm text-amber-700' : 'text-sm text-green-700'} role="status">
    {stale ? 'WooCommerce מחובר, אך מוצגים נתונים מהעדכון האחרון' : 'WooCommerce מחובר · פרטי המסחר מגיעים מהחנות'}
  </p>;
  return <div className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm">
    <p>חיבור WooCommerce יוסיף את תכולת החנות. קליטה, סילבוס ומסמכים נשארים ב־CRM.</p>
    {!link ? <Btn onClick={() => void start()} size="sm" disabled={busy}>{busy ? 'מכין חיבור…' : 'חבר WooCommerce'}</Btn> :
      <><p className="mt-1">החנות תבקש הרשאת REST לקריאה ולכתיבה בהתאם להרשאות המשתמש שלך. ה־CRM משתמש בה למוצרים בלבד.</p>
      <a href={link} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center font-semibold text-blue-700 underline">פתח את אישור החיבור באתר ↗</a></>}
    {message && <p role="alert" className="text-red-700">{message}</p>}
  </div>;
}

export function WooProductControls({ product, canWrite, onUpdated }: {
  product: Product; canWrite: boolean; onUpdated: (item: WooItem) => void;
}) {
  const item = product.woo!;
  const [name, setName] = useState(item.name);
  const [regularPrice, setRegularPrice] = useState(item.regularPrice);
  const [salePrice, setSalePrice] = useState(item.salePrice);
  const [expected, setExpected] = useState(item.modified);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const canChange = canWrite && item.type === 'simple' && !!expected;
  const changed = name.trim() !== item.name || regularPrice !== item.regularPrice || salePrice !== item.salePrice;
  const valid = !!name.trim() && priceInput(regularPrice) && (salePrice === '' || priceInput(salePrice) && Number(salePrice) < Number(regularPrice));

  async function save() {
    setConfirm(false); setBusy(true); setMessage(''); setFailed(false);
    try {
      const { item: updated } = await apiUpdateWooProduct({ id: item.id, expected, name, regularPrice, salePrice });
      setExpected(updated.modified); setName(updated.name); setRegularPrice(updated.regularPrice); setSalePrice(updated.salePrice);
      onUpdated(updated); setMessage('המוצר נשמר ב־WooCommerce');
    } catch (err) {
      setFailed(true); setMessage(err instanceof Error ? err.message : 'שמירה בחנות נכשלה');
    } finally { setBusy(false); }
  }
  return <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3 space-y-2">
    <p className="font-semibold text-gray-800">פרטי החנות · WooCommerce #{item.id}</p>
    <p className="text-xs text-gray-600">מחיר החנות: {item.price === '' ? 'לא הוגדר' : `₪${item.price}`}{item.sku && ` · מק״ט ${item.sku}`}</p>
    <WooBuyLink product={product} />
    {canChange ? <>
      <label className="text-sm block">שם בחנות<Input value={name} onChange={setName} /></label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="text-sm">מחיר רגיל<Input value={regularPrice} onChange={setRegularPrice} /></label>
        <label className="text-sm">מחיר מבצע (אפשר להשאיר ריק)<Input value={salePrice} onChange={setSalePrice} /></label>
      </div>
      <Btn variant="secondary" onClick={() => setConfirm(true)} disabled={!valid || !changed || busy}>
        {busy ? 'שומר בחנות…' : 'שמור שינוי בחנות'}
      </Btn>
    </> : <p className="text-xs text-gray-600">עריכת מחיר ומאפייני רכישה למוצר זה מתבצעת בחנות.</p>}
    {message && <p className={failed ? 'text-red-700' : 'text-green-700'} role={failed ? 'alert' : 'status'}>{message}</p>}
    <ConfirmDialog open={confirm} message={`לעדכן את ״${name.trim()}״ באתר החי למחיר רגיל ₪${regularPrice}${salePrice ? ` ומחיר מבצע ₪${salePrice}` : ' ללא מחיר מבצע'}?`}
      onConfirm={() => void save()} onCancel={() => setConfirm(false)} />
  </div>;
}
