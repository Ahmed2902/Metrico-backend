import { describe, expect, it, vi } from 'vitest';

import { findingRegistry } from '../../../../src/modules/intelligence/findings/default-registry.js';
import { FindingsService, RETIRED_SNAPSHOT_FINDING_RULES } from '../../../../src/modules/intelligence/findings/findings.service.js';
import type { RecommendationDraft } from '../../../../src/modules/intelligence/intelligence.types.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const draft = (ruleId: string, entityId: string): RecommendationDraft => ({
  ruleId, ruleVersion: '1', category: 'INVENTORY_RISK', severity: 'HIGH', entityType: 'PRODUCT', entityId, externalEntityId: null, title: ruleId, summary: 's', suggestedAction: 'a',
  impactScore: 0.5, confidenceScore: 0.8, urgencyScore: 0.5, evidenceQuality: 'HIGH', attributionPrecision: 'SHOPIFY_COMMERCE', limitations: [],
  observationStart: new Date('2026-03-01T00:00:00Z'), observationEnd: new Date('2026-03-09T23:59:59Z'), comparisonStart: null, comparisonEnd: null,
  evidence: { source: 'x', stockAvailable: 3, recentUnitsPerDay: 1, daysCover: 3, revenueShare: 0.1 },
});

describe('Inventory findings in the findings run (AHM-201)', () => {
  it('registers the four inventory rules under Products', () => {
    for (const ruleId of ['inventory_stockout_before_restock', 'inventory_reorder_now', 'inventory_ads_on_low_stock', 'inventory_slow_moving_value']) {
      expect(findingRegistry.describe(ruleId), ruleId).toMatchObject({ area: 'PRODUCTS', domain: 'inventory' });
    }
  });

  it('drops the legacy store-default inventory rules from the snapshot and keeps the source drafts', async () => {
    const snapshot = { recommendations: [draft('inventory_runway_risk', 'p1'), draft('inventory_spend_conflict', 'p1'), draft('unified_inventory_paid_spend_conflict', 'p1'), draft('unified_inventory_overstock_weak_demand', 'p1'), draft('shared_exposure_inventory_conflict', 'p2')], dataQuality: [] };
    const service = new FindingsService(
      { courierMode: vi.fn().mockResolvedValue('none') } as never,
      { snapshot: vi.fn().mockResolvedValue(snapshot) } as never,
      findingRegistry,
      () => new Date('2026-03-10T03:00:00Z'),
      async () => new Map(),
    ).registerSource(async () => [draft('inventory_ads_on_low_stock', 'p1')]);
    const { findings } = await service.build(storeId);
    const rules = findings.map((f) => f.ruleId);
    expect(rules).toContain('inventory_ads_on_low_stock');
    for (const retired of RETIRED_SNAPSHOT_FINDING_RULES) expect(rules).not.toContain(retired);
    expect(RETIRED_SNAPSHOT_FINDING_RULES.has('shared_exposure_inventory_conflict')).toBe(false);
  });
});
