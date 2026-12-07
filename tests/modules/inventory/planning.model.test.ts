import { describe, expect, it } from 'vitest';

import { applyPatch, isEmptyOverride, overrideInputSchema, resolvePlanning, sameOverride, type OverrideValues, type StoreDefaults } from '../../../src/modules/inventory/planning.model.js';

const defaults: StoreDefaults = { leadTimeDays: 14, safetyBufferDays: 7, supplierName: 'Store Supplier', lowStockThreshold: 5, merchantConfirmed: true };
const none: OverrideValues = { leadTimeDays: null, safetyBufferDays: null, supplierName: null };

describe('Planning resolution (AHM-198)', () => {
  it('uses the store default when nothing is overridden, and adds lead time and buffer for the cover', () => {
    const r = resolvePlanning(defaults, null, null);
    expect(r.leadTimeDays).toEqual({ value: 14, source: 'STORE', merchantConfirmed: true });
    expect(r.safetyBufferDays).toEqual({ value: 7, source: 'STORE', merchantConfirmed: true });
    expect(r.supplierName).toEqual({ value: 'Store Supplier', source: 'STORE', merchantConfirmed: true });
    expect(r.coverDays).toBe(21);
  });

  it('variant beats product beats store, one field at a time', () => {
    const product = { ...none, leadTimeDays: 30, supplierName: 'Product Supplier' };
    const variant = { ...none, leadTimeDays: 45 };
    const r = resolvePlanning(defaults, product, variant);
    expect(r.leadTimeDays).toMatchObject({ value: 45, source: 'VARIANT' });
    expect(r.supplierName).toMatchObject({ value: 'Product Supplier', source: 'PRODUCT' });
    expect(r.safetyBufferDays).toMatchObject({ value: 7, source: 'STORE' });
    expect(r.coverDays).toBe(52);
  });

  it('keeps zero as a real setting, not as missing', () => {
    const r = resolvePlanning(defaults, { ...none, leadTimeDays: 5 }, { ...none, leadTimeDays: 0, safetyBufferDays: 0 });
    expect(r.leadTimeDays).toMatchObject({ value: 0, source: 'VARIANT' });
    expect(r.safetyBufferDays).toMatchObject({ value: 0, source: 'VARIANT' });
    expect(r.coverDays).toBe(0);
  });

  it('says so when the store values are only Metrico starting values, and when there is no supplier', () => {
    const r = resolvePlanning({ ...defaults, supplierName: null, merchantConfirmed: false }, null, { ...none, safetyBufferDays: 3 });
    expect(r.leadTimeDays.merchantConfirmed).toBe(false);
    expect(r.safetyBufferDays).toMatchObject({ value: 3, source: 'VARIANT', merchantConfirmed: true });
    expect(r.supplierName).toEqual({ value: null, source: 'NONE', merchantConfirmed: false });
  });
});

describe('Override changes', () => {
  it('leaves out = unchanged, null = follow the next level up', () => {
    const current = { leadTimeDays: 30, safetyBufferDays: 5, supplierName: 'A' };
    expect(applyPatch(current, { leadTimeDays: 10 })).toEqual({ leadTimeDays: 10, safetyBufferDays: 5, supplierName: 'A' });
    expect(applyPatch(current, { safetyBufferDays: null, supplierName: null })).toEqual({ leadTimeDays: 30, safetyBufferDays: null, supplierName: null });
    expect(applyPatch(null, { supplierName: 'B' })).toEqual({ leadTimeDays: null, safetyBufferDays: null, supplierName: 'B' });
    expect(isEmptyOverride(applyPatch(current, { leadTimeDays: null, safetyBufferDays: null, supplierName: null }))).toBe(true);
    expect(sameOverride(null, none)).toBe(true);
    expect(sameOverride(current, applyPatch(current, { leadTimeDays: 30 }))).toBe(true);
  });

  it('needs exactly one target and at least one field, and keeps days in range', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(overrideInputSchema.safeParse({ variantId: id, leadTimeDays: 10 }).success).toBe(true);
    expect(overrideInputSchema.safeParse({ productId: id, supplierName: null }).success).toBe(true);
    expect(overrideInputSchema.safeParse({ leadTimeDays: 10 }).success).toBe(false);
    expect(overrideInputSchema.safeParse({ productId: id, variantId: id, leadTimeDays: 10 }).success).toBe(false);
    expect(overrideInputSchema.safeParse({ variantId: id }).success).toBe(false);
    expect(overrideInputSchema.safeParse({ variantId: id, leadTimeDays: -1 }).success).toBe(false);
    expect(overrideInputSchema.safeParse({ variantId: id, safetyBufferDays: 366 }).success).toBe(false);
    expect(overrideInputSchema.safeParse({ variantId: id, leadTimeDays: 1.5 }).success).toBe(false);
    expect(overrideInputSchema.safeParse({ variantId: id, supplierName: '   ' }).success).toBe(false);
    expect(overrideInputSchema.safeParse({ variantId: id, leadTimeDays: 1, surprise: true }).success).toBe(false);
  });
});
