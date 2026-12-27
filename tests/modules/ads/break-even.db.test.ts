import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { AdsRepository } from '../../../src/modules/ads/ads.repository.js';
import { BreakEvenService } from '../../../src/modules/ads/break-even.service.js';
import type { Line, Statement, ValueState } from '../../../src/modules/business-performance/money-statement.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00.000Z');
const at = (iso: string) => new Date(iso);

const line = (amount: number | null, state: ValueState = amount === null ? 'UNKNOWN' : 'KNOWN'): Line => ({ amount, knownAmount: amount ?? 0, state, coverage: null, sources: [], notes: [] });
/** A statement whose other variable costs are (800 + 300 + 400 + 100 - 500) / 10,000 = 11% of product revenue. */
const statement = () =>
  ({
    orders: 100,
    revenue: { netRevenue: line(10_000), shippingCharged: line(500) },
    costs: { shippingCost: line(800), paymentFees: line(300), returnLoss: line(400), otherCosts: line(100) },
  }) as unknown as Statement;

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.advertisingProductMapping.deleteMany({ where: { ad: { account: { storeId } } } });
    await prisma.advertisingDailyMetric.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAd.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingCampaign.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAccount.deleteMany({ where: { storeId } });
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId } });
    await prisma.orderLineEconomics.deleteMany({ where: { storeId } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

async function fixture() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Break-even', myshopifyDomain: `be-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
  storeIds.push(store.id);
  const product = (title: string) => prisma.product.create({ data: { storeId: store.id, shopifyProductId: `gid://shopify/Product/${randomUUID()}`, title, status: 'ACTIVE' } });
  const [pa, pb] = [await product('Product A'), await product('Product B')];

  const order = async (name: string, iso: string, total: number, productId: string, revenueNet: number, cogsNet: number | null) => {
    const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: at(iso), currencyCode: 'EGP', currentTotalAmount: total } });
    const item = await prisma.orderLineItem.create({ data: { orderId: o.id, productId, shopifyLineItemId: `gid://shopify/LineItem/${randomUUID()}`, title: 'x', quantity: 1, currentQuantity: 1 } });
    await prisma.orderLineEconomics.create({ data: { storeId: store.id, orderId: o.id, orderLineItemId: item.id, productId, orderedAt: at(iso), currency: 'EGP', unitsSold: 1, unitsRefunded: 0, unitsReversed: 0, revenueNet, cogsNet } });
    return o;
  };
  // Product A: cost known, 60% gross margin. Product B: cost missing.
  const o1 = await order('#1', '2026-03-02T09:00:00.000Z', 700, pa.id, 600, 240);
  const o2 = await order('#2', '2026-03-03T09:00:00.000Z', 450, pa.id, 400, 160);
  const o3 = await order('#3', '2026-03-04T09:00:00.000Z', 560, pb.id, 500, null);

  const account = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'META', providerEntityId: `act_${unique}`, name: 'Account', currency: 'EGP' } });
  const campaign = (key: string) => prisma.advertisingCampaign.create({ data: { accountId: account.id, providerEntityId: `cmp-${key}-${unique}`, name: `Campaign ${key}` } });
  const [c1, c2, c3] = [await campaign('1'), await campaign('2'), await campaign('3')];
  const ad = (campaignId: string, key: string) => prisma.advertisingAd.create({ data: { accountId: account.id, campaignId, providerEntityId: `ad-${key}-${unique}`, name: `Ad ${key}` } });
  const [ad1, ad1b, ad2, ad3] = [await ad(c1.id, '1'), await ad(c1.id, '1b'), await ad(c2.id, '2'), await ad(c3.id, '3')];
  const spend = (adId: string, campaignId: string, amount: number) => prisma.advertisingDailyMetric.create({ data: { metricKey: randomUUID(), accountId: account.id, campaignId, adId, level: 'AD', date: new Date('2026-03-05T00:00:00.000Z'), currency: 'EGP', spend: amount, impressions: 1000, clicks: 20 } });
  await spend(ad1.id, c1.id, 300);
  await spend(ad1b.id, c1.id, 100); // unmapped spend in campaign 1
  await spend(ad2.id, c2.id, 100);
  await spend(ad3.id, c3.id, 50);
  const map = (adId: string, productId: string, confidence: number, isMerchantConfirmed = false) =>
    prisma.advertisingProductMapping.create({ data: { adId, productId, source: 'URL', confidence, isMerchantConfirmed } });
  await map(ad1.id, pa.id, 0.95);
  await map(ad2.id, pb.id, 0.95);
  await map(ad3.id, pa.id, 0.5); // a guess: never feeds a margin

  const evidence = (orderId: string, campaignExternalId: string, placedAt: string) =>
    prisma.orderAttributionEvidence.create({
      data: { storeId: store.id, orderId, version: 1, model: 'LAST_NON_DIRECT', modelVersion: 1, lookbackDays: 7, reason: 'INITIAL', orderPlacedAt: at(placedAt), state: 'ATTRIBUTED', channel: 'PAID_SOCIAL', provider: 'META', paid: true, basis: 'CLICK_ID', touchCount: 1, winningIndex: 0, touches: [{ campaignExternalId, adGroupExternalId: null, adExternalId: null }], inputHash: randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '') },
    });
  await evidence(o1.id, c1.providerEntityId, '2026-03-02T09:00:00.000Z');
  await evidence(o2.id, c1.providerEntityId, '2026-03-03T09:00:00.000Z');
  await evidence(o3.id, c2.providerEntityId, '2026-03-04T09:00:00.000Z');

  const service = new BreakEvenService(undefined, undefined, { read: async () => ({ total: statement() }) as never }, () => NOW);
  const entity = (c: { id: string; providerEntityId: string }, spendAmount: number, providerRoas: number | null) => ({ id: c.id, providerEntityId: c.providerEntityId, provider: 'META' as const, currency: 'EGP', spend: spendAmount, providerRoas });
  return { storeId: store.id, c1, c2, c3, service, entity, pa, pb, order, evidence };
}

describeDatabase('Break-even per campaign with a real database (AHM-249)', () => {
  const window = { from: '2026-03-01', to: '2026-03-10' };

  it('works out break-even ROAS from the linked product margin, with partial coverage when some spend is unlinked', async () => {
    const f = await fixture();
    const result = (await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.c1, 400, 3.5)], window)).get(f.c1.id)!;
    // Product A: (1000 - 400) / 1000 = 60% gross, minus 11% other variable costs = 49% → 1 / 0.49 = 2.04.
    expect(result.breakEven.marginRatio).toBeCloseTo(0.49, 4);
    expect(result.breakEven.roas).toBeCloseTo(2.04, 2);
    expect(result.breakEven.cpa).toBeCloseTo(49, 0);
    // 300 of 400 spend sits on an ad with a confident mapping.
    expect(result.breakEven.coveredSpendShare).toBe(0.75);
    expect(result.breakEven.state).toBe('PARTIAL');
    expect(result.breakEven.missing.map((m) => m.code)).toContain('UNMAPPED_SPEND');
  });

  it('shows what Metrico credits next to the platform, on its own basis', async () => {
    const f = await fixture();
    const result = (await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.c1, 400, 3.5)], window)).get(f.c1.id)!;
    expect(result.attributed).toMatchObject({ state: 'KNOWN', orders: 2 });
    expect(result.attributed.roas).toBeCloseTo(1000 / 400, 3); // product net revenue 600 + 400
    expect(result.attributed.orderValueRoas).toBeCloseTo(1150 / 400, 3); // order totals 700 + 450
    expect(result.attributed.roasGap).toBeCloseTo(3.5 / 2.875 - 1, 3);
    expect(result.roasVsBreakEven).toBeCloseTo(2.5 / (1 / 0.49) - 1, 2);
  });

  it('is Unknown, naming the missing cost, when the linked product has no cost', async () => {
    const f = await fixture();
    const result = (await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.c2, 100, 4)], window)).get(f.c2.id)!;
    expect(result.breakEven).toMatchObject({ roas: null, cpa: null, marginRatio: null, state: 'UNKNOWN' });
    expect(result.breakEven.missing.map((m) => m.code)).toContain('PRODUCT_COST_MISSING');
    expect(result.roasVsBreakEven).toBeNull();
  });

  it('ignores a low-confidence mapping', async () => {
    const f = await fixture();
    const result = (await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.c3, 50, null)], window)).get(f.c3.id)!;
    expect(result.breakEven.state).toBe('UNKNOWN');
    expect(result.breakEven.missing.map((m) => m.code)).toContain('NO_MAPPED_PRODUCTS');
  });

  it('gives zero credited orders to a campaign the pixel credited none, once the pixel credits others', async () => {
    const f = await fixture();
    const result = (await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.c3, 50, 2)], window)).get(f.c3.id)!;
    expect(result.attributed).toMatchObject({ state: 'KNOWN', orders: 0, roas: 0 });
  });

  it('has no first-party result, instead of a zero, when the pixel credited no order at all', async () => {
    const f = await fixture();
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId: f.storeId } });
    const result = (await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.c1, 400, 3.5)], window)).get(f.c1.id)!;
    expect(result.attributed).toMatchObject({ state: 'UNKNOWN', orders: null, roas: null });
    expect(result.attributed.note).toMatch(/no order/i);
  });

  it('does not count orders from another store', async () => {
    const f = await fixture();
    const other = await fixture();
    const result = (await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.c1, 400, 3.5)], window)).get(f.c1.id)!;
    expect(result.attributed.orders).toBe(2);
    expect(other.storeId).not.toBe(f.storeId);
  });

  it('splits credited product sales by whether the campaign advertises the product (AHM-317)', async () => {
    const f = await fixture();
    const other = await fixture();
    const [wrong, untagged, unlinked, cancelled] = [
      await f.order('#4', '2026-03-05T09:00:00.000Z', 90, f.pb.id, 80, 10),
      await f.order('#5', '2026-03-05T09:00:00.000Z', 70, f.pa.id, 60, 10),
      await f.order('#6', '2026-03-05T09:00:00.000Z', 40, f.pa.id, 30, 10),
      await f.order('#7', '2026-03-05T09:00:00.000Z', 999, f.pa.id, 999, 10),
    ];
    await prisma.order.update({ where: { id: cancelled.id }, data: { cancelledAt: at('2026-03-06T09:00:00.000Z') } });
    await f.evidence(wrong.id, f.c1.providerEntityId, '2026-03-05T09:00:00.000Z'); // campaign 1 advertises product A only
    await f.evidence(untagged.id, '', '2026-03-05T09:00:00.000Z');
    await f.evidence(unlinked.id, f.c3.providerEntityId, '2026-03-05T09:00:00.000Z'); // campaign 3 has only a guessed product
    await f.evidence(cancelled.id, f.c1.providerEntityId, '2026-03-05T09:00:00.000Z');
    const read = (storeId: string) => new AdsRepository().productSales(storeId, at('2026-03-01T00:00:00.000Z'), at('2026-03-10T23:59:59.000Z'), 'EGP');
    const rows = await read(f.storeId);
    expect(rows.map((r) => [r.title, r.match, r.sales]).sort()).toEqual([
      ['Product A', 'MATCHED', 1000], ['Product A', 'NOT_KNOWN', 30], ['Product A', 'NO_TAG', 60], ['Product B', 'MATCHED', 500], ['Product B', 'MISMATCHED', 80],
    ]);
    expect((await read(other.storeId)).map((r) => r.match)).toEqual(['MATCHED', 'MATCHED']);

    // With a courier the orders are handed in: only these count, whatever day they were placed, and never one of another store.
    const theirs = await prisma.order.findFirstOrThrow({ where: { storeId: other.storeId } });
    const later = [at('2026-03-20T00:00:00.000Z'), at('2026-03-21T00:00:00.000Z'), 'EGP', [wrong.id, theirs.id]] as const;
    expect((await new AdsRepository().productSales(f.storeId, ...later)).map((r) => [r.title, r.match, r.sales])).toEqual([['Product B', 'MISMATCHED', 80]]);
    expect(await new AdsRepository().firstPartyResults(f.storeId, ...later)).toMatchObject({ totalOrders: 1, ordersWithEvidence: 1 });
    expect(await new AdsRepository().productSales(f.storeId, later[0], later[1], 'EGP', [])).toEqual([]);
  });
});
