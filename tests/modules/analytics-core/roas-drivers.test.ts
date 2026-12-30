import { describe, expect, it } from 'vitest';
import type { MetaMetrics } from '../../../src/modules/analytics-core/index.js';
import { deliveredRoasDrivers, roasDrivers } from '../../../src/modules/analytics-core/index.js';

const base: MetaMetrics = {
  sourceRows: 7,
  spend: 1000,
  impressions: 100_000,
  clicks: 2000,
  purchases: 40,
  purchaseValue: 4000,
  providerRoas: null,
  cpa: null,
  ctr: null,
  cpc: null,
  cpm: null,
  averageDailyFrequency: null,
};

describe('roasDrivers', () => {
  it('splits the change so the shares add up to 100% and the contributions to the ROAS change', () => {
    // Same spend and reach, but fewer clicks and a lower order value: ROAS 4.0 -> 2.2
    const now = { ...base, clicks: 1200, purchases: 24, purchaseValue: 2200 };
    const result = roasDrivers(now, base);
    if (result.status !== 'OK') throw new Error('expected OK');
    expect(result.roas.previous).toBeCloseTo(4, 6);
    expect(result.roas.current).toBeCloseTo(2.2, 6);
    expect(result.drivers.reduce((sum, d) => sum + d.sharePercent, 0)).toBeCloseTo(100, 6);
    expect(result.drivers.reduce((sum, d) => sum + d.contribution, 0)).toBeCloseTo(result.roasChange, 6);
    expect(result.biggest).toBe('clickRate');
    const cpm = result.drivers.find((d) => d.key === 'cpm')!;
    expect(cpm.sharePercent).toBeCloseTo(0, 6);
  });

  it('counts a higher CPM as working against ROAS', () => {
    const now = { ...base, spend: 1500, purchaseValue: 4000 };
    const result = roasDrivers(now, base);
    if (result.status !== 'OK') throw new Error('expected OK');
    expect(result.roasChange).toBeLessThan(0);
    const cpm = result.drivers.find((d) => d.key === 'cpm')!;
    expect(cpm.sharePercent).toBeGreaterThan(99);
    expect(result.biggest).toBe('cpm');
  });

  it('keeps a driver that worked the other way negative', () => {
    const now = { ...base, purchases: 20, purchaseValue: 3000 }; // fewer buyers, bigger baskets
    const result = roasDrivers(now, base);
    if (result.status !== 'OK') throw new Error('expected OK');
    expect(result.drivers.find((d) => d.key === 'orderValue')!.sharePercent).toBeLessThan(0);
    expect(result.drivers.reduce((sum, d) => sum + d.sharePercent, 0)).toBeCloseTo(100, 6);
  });

  it('says there is nothing to compare when the previous period has no spend', () => {
    expect(roasDrivers(base, { ...base, spend: 0 })).toEqual({ status: 'NOTHING_TO_COMPARE', reason: 'NO_PREVIOUS_SPEND' });
    expect(roasDrivers(base, { ...base, sourceRows: 0 })).toEqual({ status: 'NOTHING_TO_COMPARE', reason: 'NO_PREVIOUS_SPEND' });
  });

  it('is not available (never 0) when the platform does not report purchases', () => {
    expect(roasDrivers({ ...base, purchases: null, purchaseValue: null }, base)).toEqual({
      status: 'NOT_AVAILABLE',
      reason: 'PURCHASES_NOT_REPORTED',
    });
  });

  it('is not available when a period has no purchases', () => {
    expect(roasDrivers({ ...base, purchases: 0, purchaseValue: 0 }, base)).toEqual({
      status: 'NOT_AVAILABLE',
      reason: 'NO_PURCHASES',
    });
  });

  it('reports no change when ROAS is identical', () => {
    expect(roasDrivers(base, base)).toEqual({ status: 'NOTHING_TO_COMPARE', reason: 'NO_CHANGE', roas: { current: 4, previous: 4 } });
  });

  it('does not split a ROAS that barely moved, however much its factors did', () => {
    // Half as many clicks that buy twice as often: 4.0 to 4.05. The shares would be thousands of percent.
    const result = roasDrivers({ ...base, clicks: 1000, purchaseValue: 4050 }, base);
    expect(result).toEqual({ status: 'NOTHING_TO_COMPARE', reason: 'NO_CHANGE', roas: { current: 4.05, previous: 4 } });
    expect(roasDrivers({ ...base, clicks: 1000, purchaseValue: 4120 }, base).status).toBe('OK');
    expect(roasDrivers({ ...base, purchaseValue: 3870 }, base).status).toBe('OK');
  });

  it('says what each factor would have done alone, and names one that went the same way as ROAS', () => {
    // Click rate halved, buying more than doubled: ROAS 4.0 to 4.8.
    const result = roasDrivers({ ...base, clicks: 1000, purchases: 48, purchaseValue: 4800 }, base);
    if (result.status !== 'OK') throw new Error('expected OK');
    const effect = (key: string) => result.drivers.find((d) => d.key === key)!.effectPercent;
    expect(effect('clickRate')).toBeCloseTo(-50, 6);
    expect(effect('clickToPurchase')).toBeCloseTo(140, 6);
    expect(effect('orderValue')).toBeCloseTo(0, 6);
    expect(result.biggest).toBe('clickToPurchase');
    // Together they are the whole change.
    expect(result.drivers.reduce((product, d) => product * (1 + d.effectPercent / 100), 1)).toBeCloseTo(4.8 / 4, 9);

    // The strongest factor of a small rise pulled it down: it is not the reason for the rise.
    const mixed = roasDrivers({ ...base, impressions: 200_000, clicks: 1600, purchases: 40, purchaseValue: 4400 }, base);
    if (mixed.status !== 'OK') throw new Error('expected OK');
    expect(mixed.roasChange).toBeGreaterThan(0);
    expect(mixed.drivers.find((d) => d.key === 'clickRate')!.sharePercent).toBeLessThan(-800);
    expect(mixed.biggest).toBe('cpm');
    expect(mixed.drivers.find((d) => d.key === 'cpm')!.effectPercent).toBeCloseTo(100, 6);
  });
});

describe('deliveredRoasDrivers (AHM-306)', () => {
  // Spend 1000, 100k impressions, 2k clicks, 40 orders of 2 items at 100 each: 8000 credited, 6000 delivered = 6.0.
  const before = { spend: 1000, impressions: 100_000, clicks: 2_000, orders: 40, orderRevenue: 8_000, items: 80, deliveredRevenue: 6_000 };

  it('names the delivery rate alone when only deliveries changed, and the shares add up', () => {
    const result = deliveredRoasDrivers({ ...before, deliveredRevenue: 4_000 }, before);
    if (result.status !== 'OK') throw new Error('expected OK');
    expect(result.roas).toEqual({ current: 4, previous: 6 });
    expect(result.biggest).toBe('deliveryRate');
    expect(result.drivers.map((d) => d.key)).toEqual(['cpm', 'clickRate', 'clickToOrder', 'itemsPerOrder', 'itemValue', 'deliveryRate']);
    expect(result.drivers.find((d) => d.key === 'deliveryRate')).toMatchObject({ current: 0.5, previous: 0.75 });
    expect(result.drivers.find((d) => d.key === 'deliveryRate')!.sharePercent).toBeCloseTo(100, 6);
    expect(result.drivers.reduce((s, d) => s + d.contribution, 0)).toBeCloseTo(result.roasChange, 9);
  });

  it('splits a mixed change exactly, and keeps order value whole when an item count is missing', () => {
    const now = { spend: 1500, impressions: 120_000, clicks: 1_800, orders: 45, orderRevenue: 7_000, items: 60, deliveredRevenue: 4_500 };
    for (const [a, b] of [[now, before], [{ ...now, items: null }, before]] as const) {
      const result = deliveredRoasDrivers(a, b);
      if (result.status !== 'OK') throw new Error('expected OK');
      expect(result.drivers.reduce((s, d) => s + d.sharePercent, 0)).toBeCloseTo(100, 6);
      expect(result.drivers.reduce((s, d) => s + d.contribution, 0)).toBeCloseTo(4_500 / 1_500 - 6, 9);
      expect(result.drivers.some((d) => d.key === 'orderValue')).toBe(a.items === null);
    }
  });

  it('says why there is no split instead of using 0', () => {
    expect(deliveredRoasDrivers(before, { ...before, spend: 0 })).toEqual({ status: 'NOTHING_TO_COMPARE', reason: 'NO_PREVIOUS_SPEND' });
    expect(deliveredRoasDrivers({ ...before, orders: 0, orderRevenue: 0 }, before)).toEqual({ status: 'NOT_AVAILABLE', reason: 'NO_CREDITED_ORDERS' });
    expect(deliveredRoasDrivers({ ...before, deliveredRevenue: 0 }, before)).toEqual({ status: 'NOT_AVAILABLE', reason: 'NO_DELIVERED_ORDERS' });
  });
});
