import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { prisma } from '../../../../src/lib/prisma.js';
import { AdvertisingAnalyticsReadRepository } from '../../../../src/modules/analytics/advertising-analytics/advertising-analytics.read.repository.js';
import { aggregateMeta } from '../../../../src/modules/analytics-core/metrics/analytics.metrics.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const stores: string[] = [];

function purchaseRank(actionType: string): number {
  if (actionType === 'offsite_conversion.fb_pixel_purchase') return 0;
  if (actionType === 'omni_purchase') return 1;
  if (actionType === 'purchase') return 2;
  return actionType.toLowerCase().includes('purchase') ? 3 : 100;
}

async function refreshCanonicalPurchases(insightId: string) {
  const insight = await prisma.metaInsightDaily.findUniqueOrThrow({
    where: { id: insightId },
    select: {
      spend: true,
      actions: {
        where: {
          kind: { in: ['ACTION', 'ACTION_VALUE', 'PURCHASE_ROAS', 'WEBSITE_PURCHASE_ROAS'] },
        },
        select: { kind: true, actionType: true, value: true },
      },
    },
  });

  function selected(kind: 'ACTION' | 'ACTION_VALUE') {
    const candidates = insight.actions.filter(
      (action) => action.kind === kind && purchaseRank(action.actionType) < 100,
    );
    if (candidates.length === 0) return 0;
    const rank = Math.min(...candidates.map((action) => purchaseRank(action.actionType)));
    const type = candidates.find((action) => purchaseRank(action.actionType) === rank)?.actionType;
    return candidates
      .filter((action) => action.actionType === type)
      .reduce((sum, action) => sum + Number(action.value), 0);
  }

  function selectedRoas(kind: 'PURCHASE_ROAS' | 'WEBSITE_PURCHASE_ROAS') {
    const candidates = insight.actions.filter(
      (action) => action.kind === kind && purchaseRank(action.actionType) < 100,
    );
    if (candidates.length === 0) return null;
    const rank = Math.min(...candidates.map((action) => purchaseRank(action.actionType)));
    const type = candidates.find((action) => purchaseRank(action.actionType) === rank)?.actionType;
    const values = candidates
      .filter((action) => action.actionType === type)
      .map((action) => Number(action.value))
      .filter((value) => value > 0);
    return values.length > 0 ? Math.max(...values) : null;
  }

  const purchases = selected('ACTION');
  const directPurchaseValue = selected('ACTION_VALUE');
  const fallbackRoas = selectedRoas('WEBSITE_PURCHASE_ROAS') ?? selectedRoas('PURCHASE_ROAS');
  const spend = Number(insight.spend);
  const purchaseValue = directPurchaseValue > 0 ? directPurchaseValue : spend * (fallbackRoas ?? 0);

  await prisma.advertisingDailyMetric.update({
    where: { id: insightId },
    data: {
      conversions: purchases,
      conversionValue: purchaseValue,
      cpa: purchases > 0 ? spend / purchases : null,
      roas: spend > 0 ? purchaseValue / spend : fallbackRoas,
    },
  });
}

async function createInsight(input: {
  adAccountId: string;
  date: string;
  currency?: string;
  level?: 'AD' | 'CAMPAIGN';
  spend: number;
  impressions: number;
  clicks: number;
  frequency?: number | null;
  attributionSetting?: string | null;
}) {
  const insight = await prisma.metaInsightDaily.create({
    data: {
      insightKey: `overview-parity-${randomUUID()}`,
      adAccountId: input.adAccountId,
      level: input.level ?? 'AD',
      date: new Date(`${input.date}T00:00:00.000Z`),
      accountCurrency: input.currency ?? 'USD',
      spend: input.spend,
      impressions: BigInt(input.impressions),
      clicks: BigInt(input.clicks),
      frequency: input.frequency ?? null,
      attributionSetting: input.attributionSetting ?? null,
    },
  });

  await prisma.advertisingDailyMetric.create({
    data: {
      id: insight.id,
      metricKey: `META:${insight.insightKey}`,
      accountId: input.adAccountId,
      level: input.level ?? 'AD',
      date: insight.date,
      currency: input.currency ?? 'USD',
      spend: input.spend,
      impressions: BigInt(input.impressions),
      clicks: BigInt(input.clicks),
      frequency: input.frequency ?? null,
      conversions: 0,
      conversionValue: 0,
      providerMetrics: { attributionSetting: input.attributionSetting ?? null },
    },
  });
  return insight;
}

async function addAction(
  insightId: string,
  kind: 'ACTION' | 'ACTION_VALUE' | 'PURCHASE_ROAS' | 'WEBSITE_PURCHASE_ROAS',
  actionType: string,
  value: number,
) {
  await prisma.metaInsightAction.create({
    data: {
      actionKey: `overview-action-${randomUUID()}`,
      insightId,
      kind,
      actionType,
      value,
    },
  });
  await refreshCanonicalPurchases(insightId);
}

async function fixture() {
  const suffix = randomUUID();
  const store = await prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${suffix}`,
      name: 'Meta overview aggregate parity',
      myshopifyDomain: `meta-overview-${suffix}.myshopify.com`,
      currencyCode: 'USD',
      ianaTimezone: 'UTC',
    },
  });
  stores.push(store.id);

  const connection = await prisma.adConnection.create({ data: { provider: 'META',
      storeId: store.id,
      accessTokenCiphertext: 'test-ciphertext',
      apiVersion: 'v26.0',
    },
  });
  const selected = await prisma.metaAdAccount.create({
    data: {
      storeId: store.id,
      adConnectionId: connection.id,
      metaAccountId: 'act_selected',
      selected: true,
      name: 'Selected account',
      currency: 'USD',
    },
  });
  const deselected = await prisma.metaAdAccount.create({
    data: {
      storeId: store.id,
      adConnectionId: connection.id,
      metaAccountId: 'act_deselected',
      name: 'Deselected account',
      currency: 'USD',
    },
  });
  await prisma.advertisingAccount.createMany({
    data: [
      {
        id: selected.id,
        storeId: store.id,
        provider: 'META',
        providerEntityId: selected.metaAccountId,
        name: selected.name,
        currency: selected.currency,
      },
      {
        id: deselected.id,
        storeId: store.id,
        provider: 'META',
        providerEntityId: deselected.metaAccountId,
        name: deselected.name,
        currency: deselected.currency,
      },
    ],
  });

  const currentDirect = await createInsight({
    adAccountId: selected.id,
    date: '2026-09-01',
    spend: 100,
    impressions: 1_000,
    clicks: 100,
    frequency: 1.5,
    attributionSetting: '7d_click_1d_view',
  });
  await addAction(currentDirect.id, 'ACTION', 'offsite_conversion.fb_pixel_purchase', 2);
  await addAction(currentDirect.id, 'ACTION', 'omni_purchase', 5);
  await addAction(currentDirect.id, 'ACTION', 'purchase', 9);
  await addAction(currentDirect.id, 'ACTION_VALUE', 'offsite_conversion.fb_pixel_purchase', 240);
  await addAction(currentDirect.id, 'ACTION_VALUE', 'purchase', 900);
  await addAction(currentDirect.id, 'WEBSITE_PURCHASE_ROAS', 'offsite_conversion.fb_pixel_purchase', 8);

  const currentFallback = await createInsight({
    adAccountId: selected.id,
    date: '2026-09-02',
    spend: 50,
    impressions: 500,
    clicks: 25,
    frequency: 2,
    attributionSetting: '1d_view',
  });
  await addAction(currentFallback.id, 'ACTION', 'omni_purchase', 1);
  await addAction(currentFallback.id, 'WEBSITE_PURCHASE_ROAS', 'omni_purchase', 3);
  await addAction(currentFallback.id, 'PURCHASE_ROAS', 'omni_purchase', 4);

  await createInsight({
    adAccountId: selected.id,
    date: '2026-09-02',
    currency: 'EUR',
    spend: 20,
    impressions: 200,
    clicks: 10,
    frequency: 1.2,
    attributionSetting: '7d_click_1d_view',
  });

  const comparison = await createInsight({
    adAccountId: selected.id,
    date: '2026-08-31',
    spend: 80,
    impressions: 800,
    clicks: 40,
    frequency: 1.25,
    attributionSetting: '7d_click_1d_view',
  });
  await addAction(comparison.id, 'ACTION', 'purchase', 3);
  await addAction(comparison.id, 'ACTION_VALUE', 'purchase', 0);
  await addAction(comparison.id, 'WEBSITE_PURCHASE_ROAS', 'purchase', 0);
  await addAction(comparison.id, 'PURCHASE_ROAS', 'purchase', 2);

  // These rows must never leak into the compact overview.
  await createInsight({
    adAccountId: deselected.id,
    date: '2026-09-01',
    spend: 9_999,
    impressions: 99_999,
    clicks: 9_999,
  });
  await createInsight({
    adAccountId: selected.id,
    date: '2026-09-01',
    level: 'CAMPAIGN',
    spend: 8_888,
    impressions: 88_888,
    clicks: 8_888,
  });
  await createInsight({
    adAccountId: selected.id,
    date: '2026-08-20',
    spend: 7_777,
    impressions: 77_777,
    clicks: 7_777,
  });

  return { store, selectedAccountIds: ['act_selected'] };
}

async function cleanup(storeId: string) {
  const accounts = await prisma.metaAdAccount.findMany({
    where: { storeId },
    select: { id: true },
  });
  const accountIds = accounts.map((account) => account.id);
  if (accountIds.length > 0) {
    await prisma.metaInsightAction.deleteMany({
      where: { insight: { adAccountId: { in: accountIds } } },
    });
    await prisma.metaInsightDaily.deleteMany({ where: { adAccountId: { in: accountIds } } });
    await prisma.metaAdAccount.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.adConnection.deleteMany({ where: { storeId } });
  await prisma.store.delete({ where: { id: storeId } });
}

afterEach(async () => {
  for (const storeId of stores.splice(0)) await cleanup(storeId);
});

function dateKey(value: Date) {
  return value.toISOString().slice(0, 10);
}

describeDatabase('AdvertisingAnalyticsReadRepository', () => {
  it('matches established aggregateMeta semantics while returning only period/currency totals', async () => {
    const { store, selectedAccountIds } = await fixture();
    const repository = new AdvertisingAnalyticsReadRepository();
    const currentFrom = new Date('2026-09-01T00:00:00.000Z');
    const currentTo = new Date('2026-09-02T00:00:00.000Z');
    const comparisonFrom = new Date('2026-08-30T00:00:00.000Z');
    const comparisonTo = new Date('2026-08-31T00:00:00.000Z');

    const [legacyRows, compactRows] = await Promise.all([
      repository.getOverviewMetricRows(
        store.id,
        selectedAccountIds,
        comparisonFrom,
        currentTo,
      ),
      repository.getOverviewAggregateRows({
        storeId: store.id,
        selectedAccountIds,
        currentFrom,
        currentTo,
        comparisonFrom,
        comparisonTo,
      }),
    ]);

    expect(compactRows).toHaveLength(3);
    for (const compact of compactRows) {
      const periodRows = legacyRows.filter((row) => {
        const key = dateKey(row.date);
        const inCurrent = key >= '2026-09-01' && key <= '2026-09-02';
        const period = inCurrent ? 'CURRENT' : 'COMPARISON';
        return period === compact.period && row.accountCurrency === compact.accountCurrency;
      });
      const expected = aggregateMeta(periodRows);

      expect(compact).toMatchObject({
        spend: expected.spend,
        impressions: expected.impressions,
        clicks: expected.clicks,
        purchases: expected.purchases,
        purchaseValue: expected.purchaseValue,
      });
      expect(compact.weightedFrequency).toBeCloseTo(
        (expected.averageDailyFrequency ?? 0) * expected.impressions,
      );
      expect(new Set(compact.attributionSettings)).toEqual(
        new Set(periodRows.map((row) => row.attributionSetting).filter(Boolean)),
      );
    }

    const currentUsd = compactRows.find(
      (row) => row.period === 'CURRENT' && row.accountCurrency === 'USD',
    );
    const comparisonUsd = compactRows.find(
      (row) => row.period === 'COMPARISON' && row.accountCurrency === 'USD',
    );
    expect(currentUsd).toMatchObject({ spend: 150, purchases: 3, purchaseValue: 390 });
    expect(comparisonUsd).toMatchObject({ spend: 80, purchases: 3, purchaseValue: 160 });
  });
});
