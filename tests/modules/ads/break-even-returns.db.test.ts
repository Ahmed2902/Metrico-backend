import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BreakEvenService } from '../../../src/modules/ads/break-even.service.js';
import type { Line, Statement, ValueState } from '../../../src/modules/business-performance/money-statement.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00.000Z');
const at = (iso: string) => new Date(iso);
const line = (amount: number | null, state: ValueState = amount === null ? 'UNKNOWN' : 'KNOWN'): Line => ({ amount, knownAmount: amount ?? 0, state, coverage: null, sources: [], notes: [] });
/** Other variable costs without return loss: (800 + 300 + 100 - 500) / 10,000 = 7%. The statement's return loss is 400 in all. */
const statement = () => ({ orders: 100, revenue: { netRevenue: line(10_000), shippingCharged: line(500) }, costs: { shippingCost: line(800), paymentFees: line(300), returnLoss: line(400), otherCosts: line(100) } }) as unknown as Statement;

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.advertisingProductMapping.deleteMany({ where: { ad: { account: { storeId } } } });
    await prisma.advertisingDailyMetric.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAd.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingCampaign.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAccount.deleteMany({ where: { storeId } });
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId } });
    await prisma.returnLossCost.deleteMany({ where: { storeId } });
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.orderLineEconomics.deleteMany({ where: { storeId } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

/** Two products with the same gross margin, one campaign each. Product B's orders keep coming back from the courier. */
async function fixture() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Returns', myshopifyDomain: `br-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
  storeIds.push(store.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'x', status: 'ACTIVE' } });
  const account = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'META', providerEntityId: `act_${unique}`, name: 'Account', currency: 'EGP' } });

  const side = async (key: string) => {
    const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `gid://shopify/Product/${randomUUID()}`, title: `Product ${key}`, status: 'ACTIVE' } });
    const campaign = await prisma.advertisingCampaign.create({ data: { accountId: account.id, providerEntityId: `cmp-${key}-${unique}`, name: `Campaign ${key}` } });
    const ad = await prisma.advertisingAd.create({ data: { accountId: account.id, campaignId: campaign.id, providerEntityId: `ad-${key}-${unique}`, name: `Ad ${key}` } });
    await prisma.advertisingDailyMetric.create({ data: { metricKey: randomUUID(), accountId: account.id, campaignId: campaign.id, adId: ad.id, level: 'AD', date: new Date('2026-03-05T00:00:00.000Z'), currency: 'EGP', spend: 200, impressions: 5000, clicks: 80 } });
    await prisma.advertisingProductMapping.create({ data: { adId: ad.id, productId: product.id, source: 'URL', confidence: 0.95, isMerchantConfirmed: false } });
    const order = async (n: number, parcel: { forward: string; back?: { kind: 'RETURN_TO_SENDER' | 'CUSTOMER_RETURN'; fee: number } }) => {
      const iso = `2026-03-0${n}T09:00:00.000Z`;
      const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: `#${key}${n}`, shopifyCreatedAt: at(iso), currencyCode: 'EGP', currentTotalAmount: 550 } });
      const item = await prisma.orderLineItem.create({ data: { orderId: o.id, productId: product.id, shopifyLineItemId: `gid://shopify/LineItem/${randomUUID()}`, title: 'x', quantity: 1, currentQuantity: 1 } });
      await prisma.orderLineEconomics.create({ data: { storeId: store.id, orderId: o.id, orderLineItemId: item.id, productId: product.id, orderedAt: at(iso), currency: 'EGP', unitsSold: 1, unitsRefunded: 0, unitsReversed: 0, revenueNet: 500, cogsNet: 200 } });
      await prisma.orderAttributionEvidence.create({
        data: { storeId: store.id, orderId: o.id, version: 1, model: 'LAST_NON_DIRECT', modelVersion: 1, lookbackDays: 7, reason: 'INITIAL', orderPlacedAt: at(iso), state: 'ATTRIBUTED', channel: 'PAID_SOCIAL', provider: 'META', paid: true, basis: 'CLICK_ID', touchCount: 1, winningIndex: 0, touches: [{ campaignExternalId: campaign.providerEntityId, adGroupExternalId: null, adExternalId: null }], inputHash: randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '') },
      });
      const base = { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA' as const, linkedOrderId: o.id, currencyCode: 'EGP' };
      await prisma.courierShipment.create({ data: { ...base, providerShipmentId: randomUUID(), kind: 'FORWARD', status: parcel.forward, shippingFeeAmount: 40 } as never });
      if (parcel.back) {
        await prisma.courierShipment.create({ data: { ...base, providerShipmentId: randomUUID(), kind: parcel.back.kind, status: 'RETURNED', shippingFeeAmount: parcel.back.fee } as never });
        await prisma.returnLossCost.create({ data: { storeId: store.id, orderId: o.id, eventId: `fee-${randomUUID()}`, component: 'RETURN_SHIPPING', amount: parcel.back.fee, currencyCode: 'EGP', source: 'BOSTA_CHARGE', evidenced: true, confirmedAt: at(iso) } });
      }
      return o;
    };
    return { product, campaign, order };
  };
  const a = await side('A');
  const b = await side('B');
  // A: five orders, all delivered. B: five orders, two refused and sent back (never delivered), one moving, two delivered.
  for (let n = 1; n <= 5; n++) await a.order(n, { forward: 'DELIVERED' });
  await b.order(1, { forward: 'RETURNED', back: { kind: 'RETURN_TO_SENDER', fee: 150 } });
  await b.order(2, { forward: 'RETURNED', back: { kind: 'RETURN_TO_SENDER', fee: 150 } });
  await b.order(3, { forward: 'IN_TRANSIT' });
  await b.order(4, { forward: 'DELIVERED' });
  await b.order(5, { forward: 'DELIVERED' });
  const service = new BreakEvenService(undefined, undefined, { read: async () => ({ total: statement() }) as never }, () => NOW);
  const entity = (c: { id: string; providerEntityId: string }) => ({ id: c.id, providerEntityId: c.providerEntityId, provider: 'META' as const, currency: 'EGP', spend: 200, providerRoas: 5 });
  return { storeId: store.id, a, b, service, entity };
}

describeDatabase('Break-even counts parcels the courier brought back (AHM-266)', () => {
  const window = { from: '2026-03-01', to: '2026-03-10' };

  it('gives the product that keeps coming back a lower margin than one that does not, and says so in the basis', async () => {
    const f = await fixture();
    const result = await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.a.campaign), f.entity(f.b.campaign)], window);
    const [ra, rb] = [result.get(f.a.campaign.id)!.breakEven, result.get(f.b.campaign.id)!.breakEven];
    // Same gross margin (60%). The statement's 400 of return loss is shared by what each product's own orders recorded: all of it on B.
    expect(ra.marginRatio).toBeCloseTo(0.6 - 0.07, 3);
    expect(rb.marginRatio).toBeCloseTo(0.6 - 0.07 - 400 / 2_500, 3);
    expect(rb.roas!).toBeGreaterThan(ra.roas!);
    expect(rb.basis).toContain('return loss these products carry');
  });

  it('leaves orders the courier brought back out of what an ad is credited with, and says how many are still moving', async () => {
    const f = await fixture();
    const result = await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.a.campaign), f.entity(f.b.campaign)], window);
    const a = result.get(f.a.campaign.id)!.attributed;
    const b = result.get(f.b.campaign.id)!.attributed;
    expect(a).toMatchObject({ orders: 5, returnedOrders: 0, stillMovingShare: 0 });
    // Five credited, two came back: three count, one of them still moving.
    expect(b).toMatchObject({ orders: 3, returnedOrders: 2 });
    expect(b.stillMovingShare).toBeCloseTo(1 / 3, 3);
    expect(b.roas).toBeCloseTo((3 * 500) / 200, 3);
    expect(a.roas).toBeCloseTo((5 * 500) / 200, 3);
    // The platform-comparable order value still counts every credited order.
    expect(b.orderValueRoas).toBeCloseTo((5 * 550) / 200, 3);
  });

  it('counts a customer return after delivery as brought back too', async () => {
    const f = await fixture();
    await f.b.order(6, { forward: 'DELIVERED', back: { kind: 'CUSTOMER_RETURN', fee: 60 } });
    const result = await f.service.forEntities(f.storeId, 'CAMPAIGN', [f.entity(f.b.campaign)], window);
    // Two refused before delivery plus this one returned after it; six credited, three count.
    expect(result.get(f.b.campaign.id)!.attributed).toMatchObject({ orders: 3, returnedOrders: 3 });
  });
});
