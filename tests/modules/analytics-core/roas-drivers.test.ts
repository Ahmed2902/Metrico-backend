import { describe, expect, it } from 'vitest';
import type { MetaMetrics } from '../../../src/modules/analytics-core/index.js';
import { roasDrivers } from '../../../src/modules/analytics-core/index.js';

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
    expect(roasDrivers(base, base)).toEqual({ status: 'NOTHING_TO_COMPARE', reason: 'NO_CHANGE' });
  });
});
