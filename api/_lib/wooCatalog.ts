import type { Product } from '../../src/types';

export interface WooItem {
  id: number;
  name: string;
  type: string;
  sku: string;
  status: string;
  permalink: string | null;
  price: string;
  regularPrice: string;
  salePrice: string;
  modified: string;
  purchasable: boolean;
  createdAt: string;
}

export const SHOP_ORIGIN = 'https://pinchashorvitz.co.il';

export function priceInput(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(value);
}

export function shopProductLink(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  try {
    const url = new URL(input);
    return url.origin === SHOP_ORIGIN && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function checkoutLink(item: WooItem): string | null {
  if (item.status !== 'publish' || !item.purchasable || !Number.isSafeInteger(item.id) || item.id <= 0) return null;
  if (item.type !== 'simple') return shopProductLink(item.permalink);
  const url = new URL('/checkout/', SHOP_ORIGIN);
  url.searchParams.set('add-to-cart', String(item.id));
  return url.href;
}

export function mergeWooProducts(local: Product[], items: WooItem[], verified: boolean, linkedIds: Readonly<Record<string, string>> = {}): Product[] {
  const byId = new Map(local.map(p => [p.id, p]));
  const linked = new Set<string>();
  const remote = items.map(item => {
    const id = linkedIds[item.id] ?? `woo-${item.id}`;
    linked.add(id);
    const existing = byId.get(id);
    return {
      ...existing,
      id, name: existing?.crmDisplayName?.trim() || item.name, price: Number(item.price) || 0,
      active: !existing?.crmHidden && item.status === 'publish' && item.purchasable && item.price !== '',
      category: existing?.category ?? 'WooCommerce',
      createdAt: existing?.createdAt ?? item.createdAt,
      shortDescription: existing?.shortDescription ?? '',
      description: existing?.description ?? '',
      onboardingSteps: existing?.onboardingSteps ?? [],
      testimonials: existing?.testimonials ?? [],
      woo: { ...item, verified },
    };
  });
  const historical = local.filter(p => !linked.has(p.id)).map(p => {
    const previouslyLinked = /^woo-\d+$/.test(p.id) || Object.values(linkedIds).includes(p.id);
    // Keep CRM-only fields and historical references; no sale if Woo removed the product.
    return verified && previouslyLinked ? { ...p, active: false } : p;
  });
  return [...historical, ...remote];
}

export function stripWooFields(product: Product): Omit<Product, 'woo'> {
  const { woo: ignored, ...base } = product;
  void ignored;
  return base;
}
