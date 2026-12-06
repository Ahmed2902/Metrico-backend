import { describe, expect, it, vi } from 'vitest';

import { UnifiedProductAdsService } from '../../../../src/modules/intelligence/product-ads/product-ads.service.js';
import { mappedSpendByMethod, mappingMethod, reconcileSpend } from '../../../../src/modules/intelligence/product-ads/product-ads.reconciliation.js';

describe('reconcileSpend', () => {
  it('mapped plus unmapped equals total spend, with unmapped split by reason', () => {
    const r = reconcileSpend({ totalSpend: 1000, exactSpend: 400, sharedSpend: 250, ambiguousSpend: 100 });
    expect(r.state).toBe('KNOWN');
    expect(r.mapped.spend).toBe(400);
    expect(r.unmapped.spend).toBe(600);
    expect(r.unmapped.byReason).toEqual({ shared: 250, ambiguous: 100, noMapping: 250 });
    expect(r.mapped.spend! + r.unmapped.spend!).toBe(r.totalSpend);
    expect(r.reconciles).toBe(true);
    expect(r.mapped.share).toBe(0.4);
    expect(r.unmapped.label).toBe('Unmapped');
  });

  it('holds for awkward cents and for zero spend', () => {
    const r = reconcileSpend({ totalSpend: 100.1, exactSpend: 33.37, sharedSpend: 33.37, ambiguousSpend: 0.01 });
    expect(r.reconciles).toBe(true);
    expect(Math.round((r.mapped.spend! + r.unmapped.spend!) * 100)).toBe(Math.round(r.totalSpend! * 100));
    const zero = reconcileSpend({ totalSpend: 0, exactSpend: 0, sharedSpend: 0, ambiguousSpend: 0 });
    expect(zero).toMatchObject({ state: 'KNOWN', reconciles: true, mapped: { spend: 0, share: null } });
  });

  it('is UNKNOWN (never 0) when the total is not known, and refuses to hide a disagreement', () => {
    const none = reconcileSpend({ totalSpend: null, exactSpend: 5, sharedSpend: 0, ambiguousSpend: 0 });
    expect(none).toMatchObject({ state: 'UNKNOWN', reconciles: false, mapped: { spend: null }, unmapped: { spend: null } });
    const over = reconcileSpend({ totalSpend: 100, exactSpend: 90, sharedSpend: 30, ambiguousSpend: 0 });
    expect(over.state).toBe('UNKNOWN');
    expect(over.reconciles).toBe(false);
    expect(over.mapped.spend).toBeNull();
  });
});

describe('mapping methods', () => {
  it('names how a mapping was made, a merchant confirmation winning', () => {
    expect(mappingMethod('CATALOG_ITEM', false)).toBe('CATALOG');
    expect(mappingMethod('PRODUCT_SET', false)).toBe('CATALOG');
    expect(mappingMethod('CREATIVE_PRODUCT_DATA', false)).toBe('DIRECT_AD');
    expect(mappingMethod('LANDING_PAGE', false)).toBe('DIRECT_AD');
    expect(mappingMethod('MANUAL', false)).toBe('MANUAL');
    expect(mappingMethod('CATALOG_ITEM', true)).toBe('MANUAL');
  });

  it('splits a product\'s mapped spend by method and counts a multi-mapped ad once', () => {
    const out = mappedSpendByMethod({
      exactAdIds: new Set(['a', 'b', 'c']),
      mappings: [
        { adId: 'a', source: 'CATALOG_ITEM', merchantConfirmed: false },
        { adId: 'a', source: 'URL', merchantConfirmed: false },
        { adId: 'b', source: 'URL', merchantConfirmed: false },
        { adId: 'c', source: 'MANUAL', merchantConfirmed: true },
        { adId: 'other', source: 'URL', merchantConfirmed: false },
      ],
      adSpend: [{ adId: 'a', spend: 40 }, { adId: 'a', spend: 10 }, { adId: 'b', spend: 25 }, { adId: 'c', spend: 5 }, { adId: 'other', spend: 999 }],
    });
    expect(out.map((m) => [m.method, m.spend, m.ads])).toEqual([['MANUAL', 5, 1], ['CATALOG', 50, 1], ['DIRECT_AD', 25, 1]]);
    expect(out.reduce((s, m) => s + m.spend, 0)).toBe(80);
  });
});

describe('product ads summary reconciliation', () => {
  const storeId = '11111111-1111-4111-8111-111111111111';
  const now = new Date('2026-09-24T12:00:00.000Z');
  const account = { id: 'acc-1', provider: 'META', currency: 'USD' };
  const metric = (period: string, spend: number) => ({ period, accountId: 'acc-1', currency: 'USD', spend });
  const accounting = (period: string, classification: string, spend: number) => ({ period, classification, provider: 'META', spend });

  function build(over: { total: number; rows: ReturnType<typeof accounting>[] }) {
    const scope = { resolve: vi.fn().mockResolvedValue({ states: [], allSelectedAccounts: [account], accounts: [account] }) };
    const advertising = { metricRows: vi.fn().mockResolvedValue([metric('CURRENT', over.total), metric('COMPARISON', over.total)]) };
    const repository = {
      mappingAccountingRows: vi.fn().mockResolvedValue(over.rows),
      rankedProductCandidates: vi.fn().mockResolvedValue({ productIds: [], total: 0 }),
      activeMappings: vi.fn().mockResolvedValue([]),
      mappingResolutionsForProducts: vi.fn().mockResolvedValue([]),
      adMetricRows: vi.fn().mockResolvedValue([]),
      productIdentities: vi.fn().mockResolvedValue([]),
    };
    const context = {
      getContext: vi.fn().mockResolvedValue({
        id: storeId, currencyCode: 'USD', ianaTimezone: 'UTC', inventoryIntelligenceMode: 'TRUSTED', inventoryRestockLeadTimeDays: 14, inventoryLowStockThreshold: 5,
        shopifyConnection: { status: 'ACTIVE', scopes: [], lastSyncedAt: now }, successfulOrderHistorySync: { status: 'SUCCEEDED' },
        pixelInstallation: null, storefrontBehaviorRollup: { lastRolledUpAt: null, lastError: null },
      }),
    };
    return new UnifiedProductAdsService(
      scope as never, advertising as never, repository as never,
      { getProductEconomicsAggregates: vi.fn().mockResolvedValue([]) } as never,
      { getInventoryEvidenceAggregates: vi.fn().mockResolvedValue([]) } as never,
      { getEvidence: vi.fn().mockResolvedValue([]) } as never,
      context as never,
    );
  }

  it('mapped spend plus unmapped spend equals the account total', async () => {
    const service = build({ total: 1000, rows: [accounting('CURRENT', 'EXACT', 300), accounting('CURRENT', 'SHARED', 200), accounting('CURRENT', 'AMBIGUOUS', 50), accounting('COMPARISON', 'EXACT', 100)] });
    const out = await service.list(storeId, { provider: 'ALL', days: 30, page: 1, limit: 10 }, now);
    const r = out.summary.current.reconciliation;
    expect(r.reconciles).toBe(true);
    expect(r.mapped.spend! + r.unmapped.spend!).toBe(1000);
    expect(r.unmapped.byReason).toEqual({ shared: 200, ambiguous: 50, noMapping: 450 });
    // The older headline `unmappedSpend` leaves out shared spend (it is reported on its own), so it equals the
    // reconciliation's ambiguous + no-mapping parts.
    expect(out.summary.current.unmappedSpend).toBe(r.unmapped.byReason.ambiguous! + r.unmapped.byReason.noMapping!);
    expect(out.summary.current.exactMappedSpend).toBe(300);
    expect(out.summary.comparison.reconciliation.mapped.spend).toBe(100);
    expect(out.summary.comparison.reconciliation.unmapped.spend).toBe(900);
  });
});
