import { describe, expect, it } from 'vitest';
import { checkoutLink, mergeWooProducts, priceInput, stripWooFields, type WooItem } from '../src/wooCatalog';
import type { Product } from '../src/types';

const links = { '9230': 'example-legacy-id' };
const local: Product = {
  id: links['9230'], name: 'מוצר CRM', price: 400, active: true, category: 'קורס',
  shortDescription: 'תקציר פנימי', description: '', createdAt: '2025-01-01',
  onboardingSteps: [{ id: 'step', title: 'הכנה', order: 1 }],
  syllabusText: 'סילבוס פנימי', testimonials: [],
};
const store: WooItem = {
  id: 9230, name: 'שם החנות', price: '5700.00', regularPrice: '5700.00', salePrice: '',
  type: 'simple', status: 'publish', sku: 'ABC', purchasable: true, modified: '2026-11-29T09:00:00',
  permalink: 'https://pinchashorvitz.co.il/product/course/', createdAt: '2025-01-01',
};
describe('WooCommerce product projection', () => {
  it('keeps the existing CRM id, syllabus and onboarding, with commercial fields from Woo', () => {
    const list = mergeWooProducts([local], [store], true, links);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: local.id, name: 'שם החנות', price: 5700, syllabusText: local.syllabusText, onboardingSteps: local.onboardingSteps });
    expect(stripWooFields(list[0])).not.toHaveProperty('woo');
    expect(local.price).toBe(400);
  });
  it('honors a hidden CRM label while preserving the original Woo data and historical ID', () => {
    const saved = { ...local, crmHidden: true, crmDisplayName: 'שם פנימי' };
    const [product] = mergeWooProducts([saved], [store], true, links);
    expect(product).toMatchObject({ id: local.id, name: 'שם פנימי', active: false, crmHidden: true, woo: { name: store.name, purchasable: true } });
    expect(stripWooFields(product)).toMatchObject({ crmHidden: true, crmDisplayName: 'שם פנימי' });
  });
  it('projects new products with stable ids and never treats an unpublished draft as sellable', () => {
    const item = { ...store, id: 123, status: 'draft' };
    expect(mergeWooProducts([], [item], true)[0]).toMatchObject({ id: 'woo-123', active: false });
    expect(checkoutLink(item)).toBeNull();
  });
  it('retains history for a linked product absent after a complete live sync', () => {
    expect(mergeWooProducts([local], [], true, links)[0]).toMatchObject({ syllabusText: local.syllabusText, active: false });
    expect(mergeWooProducts([local], [], false, links)[0].active).toBe(true);
  });
  it('starts simple products at existing Woo checkout and keeps variants at the product chooser', () => {
    expect(checkoutLink(store)).toBe('https://pinchashorvitz.co.il/checkout/?add-to-cart=9230');
    expect(checkoutLink({ ...store, type: 'variable' })).toBe(store.permalink);
    expect(checkoutLink({ ...store, type: 'variable', permalink: 'https://example.org/product/' })).toBeNull();
  });
  it('accepts zero as a real price and rejects scientific notation and extra precision', () => {
    expect(priceInput('0')).toBe(true);
    expect(priceInput('188.05')).toBe(true);
    for (const bad of ['', '-1', '1e4', '00', '1.234', 1]) expect(priceInput(bad)).toBe(false);
  });
});
