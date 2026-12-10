import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { CostPerDeliveredOrderService } from '../../../src/modules/business-performance/cost-per-delivered-order.service.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';
import { CourierOutcomesService } from '../../../src/modules/shipments/courier-outcomes.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = () => new Date('2026-12-10T10:00:00Z');

async function setupStore(courier: boolean) {
  const unique = randomUUID();
  const s = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Cost per order', myshopifyDomain: `cpo-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(s.id);
  const connection = courier ? await prisma.courierConnection.create({ data: { storeId: s.id, provider: 'BOSTA', credentialCiphertext: 'x', createdAt: new Date('2026-11-01T00:00:00Z') } }) : null;
  // The merchant chose the courier's own fees as the shipping cost source.
  if (courier) await prisma.shippingCostSetting.create({ data: { storeId: s.id, source: 'COURIER', effectiveFrom: new Date('2026-11-01T00:00:00Z') } });
  return { storeId: s.id, connectionId: connection?.id ?? null };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
      await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.shippingCostSetting.deleteMany({ where: { storeId } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

describeDatabase('cost per delivered order with a real database (AHM-274)', () => {
  const service = () =>
    new CostPerDeliveredOrderService(new MoneyService(new BusinessPerformanceRepository(), undefined, undefined, undefined, undefined, undefined, NOW), new CourierOutcomesService(undefined, NOW), new BusinessPerformanceRepository());
  const query = { from: '2026-12-01', to: '2026-12-10', days: 10, compare: false } as never;

  const mkOrder = (storeId: string, name: string, created: string, fulfilled = 'FULFILLED') =>
    prisma.order.create({
      data: { storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: new Date(created), currencyCode: 'EGP', currentTotalAmount: '1000', displayFinancialStatus: 'PENDING', displayFulfillmentStatus: fulfilled },
    });

  it('divides the courier fees of all parcels, including the one that came back, by the delivered orders', async () => {
    const s = await setupStore(true);
    const [a, b, c] = [await mkOrder(s.storeId, '#1', '2026-12-04T10:00:00Z'), await mkOrder(s.storeId, '#2', '2026-12-04T11:00:00Z'), await mkOrder(s.storeId, '#3', '2026-12-05T11:00:00Z')];
    const ship = (orderId: string, status: 'DELIVERED' | 'RETURNED', kind: 'FORWARD' = 'FORWARD') =>
      prisma.courierShipment.create({
        data: { storeId: s.storeId, courierConnectionId: s.connectionId!, provider: 'BOSTA', providerShipmentId: randomUUID(), kind, status, statusOccurredAt: new Date('2026-12-07T09:00:00Z'), linkedOrderId: orderId, shippingFeeAmount: '40', currencyCode: 'EGP' },
      });
    await ship(a.id, 'DELIVERED');
    await ship(b.id, 'DELIVERED');
    await ship(c.id, 'RETURNED');

    const out = await service().read(s.storeId, query);
    expect(out.courier.connected).toBe(true);
    expect(out.basis.deliveredBasis).toBe('COURIER_CONFIRMED');
    expect(out.total.orders).toBe(3);
    expect(out.total.deliveredOrders).toBe(2);
    expect(out.total.components.shipping.knownAmount).toBe(120);
    expect(out.total.components.shipping.state).toBe('KNOWN');
    expect(out.total.components.shipping.perDeliveredOrder).toBe(60);
    // The Money statement's own shipping line is the same 120.
    const money = await new MoneyService(new BusinessPerformanceRepository(), undefined, undefined, undefined, undefined, undefined, NOW).read(s.storeId, { from: '2026-12-01', to: '2026-12-10', days: 10, groupBy: 'month', compare: false } as never);
    expect(money.total.costs.shippingCost.knownAmount).toBe(out.total.components.shipping.knownAmount);
  });

  it('without a courier, fulfilled orders are Assumed delivered, and an unknown shipping cost is Partial, not zero', async () => {
    const s = await setupStore(false);
    await mkOrder(s.storeId, '#1', '2026-12-04T10:00:00Z');
    await mkOrder(s.storeId, '#2', '2026-12-04T11:00:00Z', 'UNFULFILLED');
    const out = await service().read(s.storeId, query);
    expect(out.courier.connected).toBe(false);
    expect(out.basis.deliveredBasis).toBe('ASSUMED');
    expect(out.total.deliveredOrders).toBe(1);
    expect(out.total.state).not.toBe('KNOWN');
    expect(out.total.value).toBeNull();
    expect(out.total.components.shipping.perDeliveredOrder).toBeNull();
  });

  it('has no per-order figure with no delivered orders', async () => {
    const s = await setupStore(false);
    await mkOrder(s.storeId, '#1', '2026-12-04T10:00:00Z', 'UNFULFILLED');
    const out = await service().read(s.storeId, query);
    expect(out.total.state).toBe('NO_DELIVERED_ORDERS');
    expect(out.total.value).toBeNull();
  });
});
