import { afterEach, describe, expect, it, vi } from 'vitest';

import { costService, paymentFeeService, shippingCostService } from '../../../src/modules/costs/index.js';
import {
  areaScores,
  capabilityItems,
  costItems,
  courierFeeItems,
  courierItems,
  fxItems,
  paymentFeeItems,
  regionItems,
  shippingItems,
  syncItems,
  AREAS,
  type AreaState,
  type DqArea,
  type DqItem,
} from '../../../src/modules/data-quality/data-quality.js';
import { DataQualityService } from '../../../src/modules/data-quality/data-quality.service.js';
import { courierModeService } from '../../../src/modules/delivery/index.js';
import { regionService } from '../../../src/modules/regions/index.js';
import { courierHealthService } from '../../../src/modules/shipments/index.js';
import { syncHealthService } from '../../../src/modules/sync-health/index.js';

const allAvailable = Object.fromEntries(AREAS.map((a) => [a, { state: 'AVAILABLE' }])) as Record<DqArea, AreaState>;
const dq = (area: DqArea, severity: DqItem['severity']): DqItem => ({ id: `${area}:${severity}`, area, code: 'X', severity, title: 't', message: 'm', count: 1, unit: 'orders', moneyAffected: null, fix: null });

describe('data quality items (AHM-220)', () => {
  it('missing COGS: severity follows unit coverage and a fully costed store has no item', () => {
    expect(costItems({ orders: 10, units: 100, unitsUnknown: 0, unitCoverage: 1 })).toEqual([]);
    expect(costItems({ orders: 0, units: 0, unitsUnknown: 0, unitCoverage: null })).toEqual([]);
    expect(costItems({ orders: 10, units: 100, unitsUnknown: 5, unitCoverage: 0.95 })[0]).toMatchObject({ severity: 'INFO', code: 'COGS_MISSING', count: 5, unit: 'units', fix: { path: '/app/settings?tab=costs' } });
    expect(costItems({ orders: 10, units: 100, unitsUnknown: 30, unitCoverage: 0.7 })[0]!.severity).toBe('WARNING');
    const bad = costItems({ orders: 10, units: 100, unitsUnknown: 80, unitCoverage: 0.2 })[0]!;
    expect(bad.severity).toBe('CRITICAL');
    expect(bad.moneyAffected).toBeNull();
    expect(bad.message).toContain('20%');
  });

  it('payment fees and shipping items keep the source code, count and fix', () => {
    const fees = paymentFeeItems([{ code: 'GATEWAY_WITHOUT_FEE_RULE', orders: 4, message: 'no rule' }, { code: 'SHOPIFY_PAYMENTS_FEES_ESTIMATED', orders: 2, message: 'est' }]);
    expect(fees.map((i) => [i.code, i.severity, i.count])).toEqual([['GATEWAY_WITHOUT_FEE_RULE', 'WARNING', 4], ['SHOPIFY_PAYMENTS_FEES_ESTIMATED', 'INFO', 2]]);
    const ship = shippingItems([{ code: 'COURIER_SHIPMENT_NOT_LINKED', orders: 3, message: 'm' }, { code: 'COURIER_FEE_MISSING', orders: 1, message: 'm' }]);
    expect(ship[0]!.fix?.path).toBe('/app/delivery?tab=unmatched');
    expect(ship[1]!.fix?.path).toBe('/app/settings?tab=shipping');
    expect(ship.every((i) => i.area === 'SHIPPING' && i.severity === 'WARNING')).toBe(true);
  });

  it('sync items: stale, never synced, not active and budget paused, per provider', () => {
    const items = syncItems([
      { provider: 'SHOPIFY', alerts: [] },
      { provider: 'META', alerts: ['STALE', 'BUDGET_PAUSED'] },
      { provider: 'TIKTOK', alerts: ['NEVER_SYNCED', 'NOT_ACTIVE'] },
    ]);
    expect(items.map((i) => i.code)).toEqual(['STALE:META', 'BUDGET_PAUSED:META', 'NEVER_SYNCED:TIKTOK', 'NOT_ACTIVE:TIKTOK']);
    expect(items.map((i) => i.severity)).toEqual(['WARNING', 'WARNING', 'CRITICAL', 'CRITICAL']);
    expect(new Set(items.map((i) => i.id)).size).toBe(4);
  });

  it('FX unavailable names the currencies and says they stay separate', () => {
    expect(fxItems([], 'EGP')).toEqual([]);
    const [item] = fxItems(['USD', 'EUR'], 'EGP');
    expect(item).toMatchObject({ area: 'FX', code: 'FX_RATE_UNAVAILABLE', severity: 'WARNING', count: 2, unit: 'currencies' });
    expect(item!.message).toMatch(/USD, EUR to EGP/);
  });

  it('provider capability gap appears only when Google Ads is connected', () => {
    expect(capabilityItems(['SHOPIFY', 'META'])).toEqual([]);
    expect(capabilityItems(['SHOPIFY', 'GOOGLE_ADS'])[0]).toMatchObject({ code: 'GOOGLE_ADS_NO_VIDEO_HOOK_HOLD', severity: 'INFO', area: 'ADVERTISING' });
  });

  it('courier items: one informational item without a courier, drift items with Bosta', () => {
    const none = courierItems('none', null);
    expect(none).toHaveLength(1);
    expect(none[0]).toMatchObject({ code: 'DELIVERY_NEEDS_COURIER', severity: 'INFO' });
    expect(courierItems('bosta', { items: [] })).toEqual([]);
    const items = courierItems('bosta', { items: [{ code: 'SHIPMENT_NO_ORDER', severity: 'WARNING', title: 'Shipments with no order', message: 'm', count: 3 }, { code: 'SHIPMENT_FEE_MISSING', severity: 'INFO', title: 't', message: 'm', count: 1 }] });
    expect(items.map((i) => [i.code, i.severity, i.count])).toEqual([['SHIPMENT_NO_ORDER', 'WARNING', 3], ['SHIPMENT_FEE_MISSING', 'INFO', 1]]);
  });

  it('unknown regions: shown when there are some, warning from half of the orders', () => {
    expect(regionItems({ orders: 0, unknownRegion: { orders: 0, notSynced: 0 } })).toEqual([]);
    expect(regionItems({ orders: 10, unknownRegion: { orders: 0, notSynced: 0 } })).toEqual([]);
    expect(regionItems({ orders: 10, unknownRegion: { orders: 2, notSynced: 1 } })[0]).toMatchObject({ severity: 'INFO', count: 2 });
    expect(regionItems({ orders: 10, unknownRegion: { orders: 6, notSynced: 6 } })[0]!.severity).toBe('WARNING');
  });
});

describe('trust score formula', () => {
  it('100 minus 40 per critical and 20 per warning, info costs nothing, floor 0, overall is the mean of scored areas', () => {
    const { areas, overall } = areaScores([dq('COSTS', 'CRITICAL'), dq('COSTS', 'WARNING'), dq('SYNC', 'INFO'), dq('SHIPPING', 'CRITICAL'), dq('SHIPPING', 'CRITICAL'), dq('SHIPPING', 'CRITICAL')], allAvailable);
    const score = (area: DqArea) => areas.find((a) => a.area === area)!.score;
    expect(score('COSTS')).toBe(40);
    expect(score('SYNC')).toBe(100);
    expect(score('SHIPPING')).toBe(0);
    expect(score('FX')).toBe(100);
    expect(overall).toBe(Math.round((40 + 100 + 0 + 100 * 5) / 8));
  });

  it('an unreadable area has no score and is never counted as clean', () => {
    const states = { ...allAvailable, FX: { state: 'UNAVAILABLE', reason: 'boom' } } as Record<DqArea, AreaState>;
    const { areas, overall } = areaScores([], states);
    expect(areas.find((a) => a.area === 'FX')).toMatchObject({ state: 'UNAVAILABLE', score: null, reason: 'boom' });
    expect(overall).toBe(100);
    const none = Object.fromEntries(AREAS.map((a) => [a, { state: 'UNAVAILABLE', reason: 'x' }])) as Record<DqArea, AreaState>;
    expect(areaScores([], none).overall).toBeNull();
  });
});

describe('DataQualityService', () => {
  const repo = { store: vi.fn(), currenciesWithoutRate: vi.fn() };
  const NOW = new Date('2026-03-10T10:00:00Z');
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    spies.splice(0).forEach((s) => s.mockRestore());
    vi.clearAllMocks();
  });
  function setup(mode: 'none' | 'bosta') {
    repo.store.mockResolvedValue({ id: 's', currencyCode: 'EGP' });
    repo.currenciesWithoutRate.mockResolvedValue(['USD']);
    spies.push(
      vi.spyOn(costService, 'coverage').mockResolvedValue({ orders: 10, units: 100, unitsUnknown: 60, unitCoverage: 0.4 } as never),
      vi.spyOn(paymentFeeService, 'summary').mockResolvedValue({ dataQuality: [{ code: 'GATEWAY_WITHOUT_FEE_RULE', orders: 4, message: 'm' }] } as never),
      vi.spyOn(shippingCostService, 'summary').mockResolvedValue({ dataQuality: [{ code: 'COURIER_FEE_MISSING', orders: 2, message: 'm' }] } as never),
      vi.spyOn(syncHealthService, 'read').mockResolvedValue({ integrations: [{ provider: 'META', alerts: ['STALE'] }, { provider: 'GOOGLE_ADS', alerts: [] }] } as never),
      vi.spyOn(courierModeService, 'get').mockResolvedValue(mode),
      vi.spyOn(regionService, 'summary').mockResolvedValue({ orders: 10, unknownRegion: { orders: 6, notSynced: 6 } } as never),
      vi.spyOn(courierHealthService, 'read').mockResolvedValue({
        courierConnected: true, items: [{ code: 'SHIPMENT_NO_ORDER', severity: 'WARNING', title: 'No order', message: 'm', count: 2 }],
      } as never),
    );
    return new DataQualityService(repo as never, () => NOW);
  }

  it('collects every source, most serious first, with a score per area', async () => {
    const out = await setup('bosta').read('s');
    expect(out.items.map((i) => i.code)).toEqual(
      expect.arrayContaining(['COGS_MISSING', 'GATEWAY_WITHOUT_FEE_RULE', 'COURIER_FEE_MISSING', 'STALE:META', 'FX_RATE_UNAVAILABLE', 'GOOGLE_ADS_NO_VIDEO_HOOK_HOLD', 'SHIPMENT_NO_ORDER', 'UNKNOWN_REGION']),
    );
    expect(out.items[0]!.severity).toBe('CRITICAL');
    expect(out.courierMode).toBe('bosta');
    expect(out.areas).toHaveLength(8);
    expect(out.areas.find((a) => a.area === 'COSTS')!.score).toBe(60);
    expect(out.counts.critical).toBe(1);
    expect(out.overallScore).not.toBeNull();
    expect(out.items.every((i) => i.moneyAffected === null || typeof i.moneyAffected.amount === 'number')).toBe(true);
  });

  it('without a courier there is a single informational delivery item and no courier drift', async () => {
    const out = await setup('none').read('s');
    const delivery = out.items.filter((i) => i.area === 'DELIVERY');
    expect(delivery.map((i) => i.code)).toEqual(['DELIVERY_NEEDS_COURIER']);
    expect(courierHealthService.read).not.toHaveBeenCalled();
  });

  it('a source that fails makes its area Unavailable with the reason, not clean', async () => {
    const service = setup('none');
    spies.push(vi.spyOn(costService, 'coverage').mockRejectedValue(new Error('costs down')));
    const out = await service.read('s');
    expect(out.areas.find((a) => a.area === 'COSTS')).toMatchObject({ state: 'UNAVAILABLE', score: null, reason: 'costs down' });
    expect(out.items.some((i) => i.area === 'COSTS')).toBe(false);
    expect(out.areas.find((a) => a.area === 'SHIPPING')!.state).toBe('AVAILABLE');
  });

  it('404s an unknown store', async () => {
    const service = setup('none');
    repo.store.mockResolvedValue(null);
    await expect(service.read('s')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('courier fee items: a prompt with no rate card, a warning with the total when charges are above it, nothing otherwise (AHM-275)', () => {
    const empty = { flags: [], totals: { byCurrency: [] } };
    expect(courierFeeItems({ state: 'NO_COURIER', ...empty })).toEqual([]);
    expect(courierFeeItems({ state: 'CHECKED', ...empty })).toEqual([]);
    expect(courierFeeItems({ state: 'NO_RATE_CARD', ...empty })[0]).toMatchObject({ code: 'COURIER_RATE_CARD_MISSING', severity: 'INFO', area: 'DELIVERY' });
    const one = courierFeeItems({ state: 'CHECKED', flags: [{ difference: 30, currencyCode: 'EGP' }, { difference: 20, currencyCode: 'EGP' }], totals: { byCurrency: [{ currencyCode: 'EGP', overcharged: 50 }] } });
    expect(one[0]).toMatchObject({ code: 'COURIER_FEE_OVERCHARGE', severity: 'WARNING', count: 2, unit: 'shipments', moneyAffected: { amount: 50, currencyCode: 'EGP' } });
    const two = courierFeeItems({ state: 'CHECKED', flags: [{ difference: 30, currencyCode: 'EGP' }, { difference: 5, currencyCode: 'USD' }], totals: { byCurrency: [{ currencyCode: 'EGP', overcharged: 30 }, { currencyCode: 'USD', overcharged: 5 }] } });
    expect(two[0]!.moneyAffected).toBeNull();
  });
});
