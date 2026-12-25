import { beforeEach, describe, expect, it, vi } from 'vitest';
const db = vi.hoisted(() => ({
  store: { findUnique: vi.fn() },
  syncRun: { findFirst: vi.fn() },
  order: { findMany: vi.fn() },
  storeFeatureFlag: { findMany: vi.fn() },
  productVariant: { findMany: vi.fn() },
  commerceEvaluation: { findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
}));
vi.mock('../../../src/lib/prisma.js', () => ({ prisma: db }));
import { CommerceService } from '../../../src/modules/commerce/commerce.service.js';
const store = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const now = new Date();
const sale = new Date(now.getTime() - 2 * 86400000);
beforeEach(() => {
  vi.clearAllMocks();
  db.store.findUnique.mockResolvedValue({
    id: store,
    name: 'Shop',
    currencyCode: 'EGP',
    ianaTimezone: 'UTC',
    shopifyConnection: {
      id: 'connection',
      status: 'ACTIVE',
      scopes: ['read_orders', 'read_all_orders'],
      lastSyncedAt: now,
    },
  });
  db.syncRun.findFirst.mockResolvedValue({ status: 'SUCCEEDED' });
  db.order.findMany.mockResolvedValue([]);
  db.storeFeatureFlag.findMany.mockResolvedValue([]);
  db.productVariant.findMany.mockResolvedValue([]);
  db.commerceEvaluation.findUnique.mockResolvedValue(null);
  db.commerceEvaluation.upsert.mockResolvedValue({ generation: 0 });
  db.commerceEvaluation.updateMany.mockResolvedValue({ count: 1 });
});
describe('commerce persistence and normalization', () => {
  it('coalesces simultaneous reads and only publishes a matching source generation', async () => {
    const service = new CommerceService();
    const [a, b] = await Promise.all([service.read(store), service.read(store)]);
    expect(a).toEqual(b);
    expect(db.order.findMany).toHaveBeenCalledTimes(1);
    expect(db.commerceEvaluation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { storeId: store, days: 7, generation: 0 } }),
    );
  });
  it('does not publish a stale snapshot after both generation-guarded writes lose a race', async () => {
    db.commerceEvaluation.updateMany.mockResolvedValue({ count: 0 });
    await expect(new CommerceService().read(store)).rejects.toThrow('data changed');
    expect(db.order.findMany).toHaveBeenCalledTimes(2);
  });
  it('preserves an explicit zero allocation rather than falling back to another discount field', async () => {
    db.order.findMany.mockResolvedValue([
      {
        id: 'order',
        processedAt: sale,
        shopifyCreatedAt: sale,
        displayFinancialStatus: 'PAID',
        lineItems: [
          {
            productId: 'p',
            variantId: 'v',
            title: 'Product',
            quantity: 2,
            currentQuantity: 2,
            originalTotal: '200',
            originalUnitPrice: '100',
            totalDiscount: '50',
            discountAllocations: [{ allocatedAmountSet: { shopMoney: { amount: '0' } } }],
            refundLines: [],
          },
        ],
      },
    ]);
    const result = await new CommerceService().evaluate(store, 7, now);
    expect(result.current).toMatchObject({ gross: 200, discounts: 0, net: 200 });
    expect(result.readiness.complete).toBe(true);
  });
  describe('with the order-discount-net switch on', () => {
    const allocated = (amount: string) => ({ allocatedAmountSet: { shopMoney: { amount, currencyCode: 'EGP' } } });
    const evaluate = (line: Record<string, unknown>, tax?: { taxesIncluded: boolean }) => {
      db.storeFeatureFlag.findMany.mockResolvedValue([{ key: 'order-discount-net' }, ...(tax ? [{ key: 'sales-without-tax' }] : [])]);
      db.order.findMany.mockResolvedValue([
        { id: 'order', processedAt: sale, shopifyCreatedAt: sale, currencyCode: 'EGP', displayFinancialStatus: 'PAID', ...tax, lineItems: [{ productId: 'p', variantId: 'v', title: 'Product', quantity: 2, currentQuantity: 2, originalTotal: '200', originalUnitPrice: '100', discountedTotal: '200', totalDiscount: '0', discountAllocations: [allocated('40')], refundLines: [], ...line }] },
      ]);
      return new CommerceService().evaluate(store, 7, now);
    };
    const back = (quantity: number, subtotal: string) => ({ quantity, subtotal, refund: { processedAt: new Date(sale.getTime() + 1000), shopifyCreatedAt: sale, currencyCode: 'EGP' } });

    it('takes the whole-order discount off, and a cent of rounding on a full refund', async () => {
      expect((await evaluate({})).current).toMatchObject({ gross: 200, discounts: 40, net: 160 });
      expect((await evaluate({ currentQuantity: 0, refundLines: [back(1, '80'), back(1, '79.99')] })).current).toMatchObject({ refunds: 160, net: 0 });
    });
    it('without the tax in prices: the net of Money, and the same discount rate', async () => {
      // 228.00 - 22.80 = 205.20, 25.20 of it tax: 180. Without tax the price is 200 and the discount 20, still 10%. One unit back: 90.
      const taxed = { originalTotal: '228', discountedTotal: '228', discountAllocations: [allocated('22.80')], taxLines: [{ priceSet: { shopMoney: { amount: '25.20', currencyCode: 'EGP' } } }], currentQuantity: 1, refundLines: [{ ...back(1, '102.60'), tax: '12.60' }] };
      expect((await evaluate(taxed, { taxesIncluded: true })).current).toMatchObject({ gross: 200, discounts: 20, refunds: 90, net: 90 });
      expect((await evaluate({ ...taxed, taxLines: null }, { taxesIncluded: true })).readiness).toMatchObject({ complete: false });
      // The switch off: 228 - 22.80 - 102.60.
      expect((await evaluate(taxed)).current).toMatchObject({ gross: 228, discounts: 22.8, net: 102.6 });
    });
    it('leaves a line it cannot read out of the amounts and says the evaluation is incomplete', async () => {
      const result = await evaluate({ discountAllocations: null });
      expect(result.readiness).toMatchObject({ complete: false, reason: '1 order lines could not be read after their discounts and refunds, so they are left out of the amounts.' });
      expect(result.current.net).toBe(0);
      expect(result.findings).toEqual([]);
    });
  });
  it('treats deleted Shopify inventory items as untracked instead of using stale balances', async () => {
    db.productVariant.findMany.mockResolvedValue([
      {
        id: 'variant-deleted-item',
        productId: 'product',
        title: 'Blue / M',
        availableForSale: true,
        inventoryPolicy: 'DENY',
        product: { title: 'Shirt', status: 'ACTIVE', deletedAt: null },
        inventoryItem: {
          id: 'inventory-deleted',
          tracked: true,
          deletedAt: now,
          currentLevels: [
            {
              available: 30,
              lastReconciledAt: now,
              location: { isActive: true, deletedAt: null, fulfillsOnlineOrders: true },
            },
          ],
        },
      },
    ]);
    const result = await new CommerceService().evaluate(store, 7, now);
    expect(result.variants[0]).toMatchObject({
      coverage: 'UNTRACKED',
      available: null,
      daysCover: null,
      slow: false,
    });
    expect(result.findings).toEqual([]);
  });
  it('withholds findings when required line prices are missing', async () => {
    db.order.findMany.mockResolvedValue([
      {
        id: 'order',
        processedAt: sale,
        shopifyCreatedAt: sale,
        displayFinancialStatus: 'PAID',
        lineItems: [
          {
            productId: 'p',
            variantId: 'v',
            title: 'Product',
            quantity: 1,
            currentQuantity: 1,
            originalTotal: null,
            originalUnitPrice: null,
            totalDiscount: null,
            discountAllocations: [],
            refundLines: [],
          },
        ],
      },
    ]);
    const result = await new CommerceService().evaluate(store, 7, now);
    expect(result.readiness.complete).toBe(false);
    expect(result.findings).toEqual([]);
  });
});


it('reuses a stored snapshot even after its former TTL expires and fresh is requested', async () => {
  db.commerceEvaluation.findUnique.mockResolvedValue({ snapshot: { reused: true }, nextRefreshAt: new Date(0) });
  await expect(new CommerceService().read(store, 7, true)).resolves.toEqual({ reused: true });
  expect(db.order.findMany).not.toHaveBeenCalled();
});
