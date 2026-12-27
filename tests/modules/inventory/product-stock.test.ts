import { describe, expect, it } from 'vitest';
import type { Forecast } from '../../../src/modules/inventory/forecast.model.js';
import type { ForecastFact } from '../../../src/modules/inventory/inventory-findings.js';
import { productStocks } from '../../../src/modules/inventory/product-stock.js';

const forecast = (over: Partial<Forecast> = {}): Forecast => ({
  state: 'FORECAST', reason: null, status: 'OK', stock: { available: 60, incoming: 0, position: 60 }, unitsPerDay: 2, daysOfCover: 30, daysOfCoverWithIncoming: null, stockOutDate: '2027-01-08', stockOutDateWithIncoming: null,
  reorderPoint: 42, daysUntilReorder: 9, reorderDate: '2026-12-18', stockOutBeforeRestock: false, planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true, coverDays: 21 },
  confidence: { level: 'HIGH', reasons: [] }, variability: { weeks: 4, weeklyCv: 0.1 }, velocityState: 'KNOWN', ...over,
} as Forecast);
const fact = (variantId: string, over: Partial<ForecastFact> = {}, f: Partial<Forecast> = {}): ForecastFact => ({
  variantId, product: { id: 'p1', title: 'Linen shirt' }, variant: { displayName: variantId, title: variantId }, unitsLast28: 56, forecast: forecast(f), unitContribution: { amount: 30, currency: 'USD' }, ...over,
});

describe('productStocks', () => {
  it('adds a product up from its variants, and calls it at risk when the variants that sell most are', () => {
    const risky = { stockOutBeforeRestock: true, status: 'REORDER_NOW' as const, daysOfCover: 4, stock: { available: 8, incoming: 0, position: 8 }, reorderPoint: 42 };
    const read = productStocks([fact('v1', { unitsLast28: 80 }, risky), fact('v2', { unitsLast28: 20 })], 'USD').get('p1')!;
    expect(read.state).toBe('KNOWN');
    expect(read.atRisk).toBe(true);
    expect(read.stockOutBeforeRestock).toBe(true);
    expect(read.daysOfCover).toBe(4); // the soonest of the at-risk variants, not the average
    expect(read.constrained).toMatchObject({ variants: 1, available: 8, unitsToOrder: 94 });
    expect(read.unitContribution).toBe(30);
    expect(read.leadTimeConfirmed).toBe(true);
  });

  it('is not at risk when only a small share of the sales sits in the at-risk variants', () => {
    const risky = { stockOutBeforeRestock: true, status: 'REORDER_NOW' as const, daysOfCover: 4 };
    const read = productStocks([fact('v1', { unitsLast28: 12 }, risky), fact('v2', { unitsLast28: 60 })], 'USD').get('p1')!;
    expect(read.atRisk).toBe(false);
    expect(read.constrained).toBeNull();
  });

  it('reports a product with no trusted forecast as Unknown with the reason, and still carries a known margin', () => {
    const read = productStocks([fact('v1', { unitsLast28: 0 }, { state: 'NO_DEMAND', unitsPerDay: 0, reason: 'No sales in the last 28 days.' })], 'USD').get('p1')!;
    expect(read.state).toBe('UNKNOWN');
    expect(read.reason).toBe('No sales in the last 28 days.');
    expect(read.daysOfCover).toBeNull();
    expect(read.unitContribution).toBe(30);
  });

  it('knows a sold-out product has nothing left, unless Shopify keeps selling it', () => {
    const gone = { state: 'OUT_OF_STOCK' as const, stockOutBeforeRestock: true, status: 'REORDER_NOW' as const, daysOfCover: 0, stock: { available: 0, incoming: 0, position: 0 } };
    expect(productStocks([fact('v1', {}, gone)], 'USD').get('p1')).toMatchObject({ state: 'KNOWN', available: 0, daysOfCover: 0, atRisk: true, stockOutBeforeRestock: true });
    expect(productStocks([fact('v1', { sellsWithoutStock: true }, gone)], 'USD').get('p1')!.state).toBe('UNKNOWN');
  });

  it('says the lead time is not confirmed when any variant uses the starting value', () => {
    const read = productStocks([fact('v1', {}, { planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: false, coverDays: 21 } })], 'USD').get('p1')!;
    expect(read.leadTimeConfirmed).toBe(false);
  });
});
