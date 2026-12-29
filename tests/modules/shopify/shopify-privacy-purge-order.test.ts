import { describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as Array<{ model: string; method: string; where: unknown }>);

vi.mock('../../../src/lib/prisma.js', () => {
  const answers: Record<string, unknown> = { findMany: [], findUnique: { id: 'store-1', shopifyConnection: null, adConnections: [] } };
  const model = (name: string) =>
    new Proxy({}, { get: (_t, method: string) => async (args?: { where?: unknown }) => (calls.push({ model: name, method, where: args?.where }), answers[method] ?? {}) });
  const tx = new Proxy({}, { get: (_t, name: string) => (name.startsWith('$') ? async () => 1 : model(name)) });
  return { prisma: { $transaction: (work: (client: unknown) => unknown) => work(tx) } };
});

import { ShopifyPrivacyPurgeRepository } from '../../../src/modules/shopify/privacy/shopify-privacy-purge.repository.js';

describe('the shop/redact purge and stock purchases', () => {
  it('deletes the store’s purchases and supplier terms before the variants and the store they point at', async () => {
    expect(await new ShopifyPrivacyPurgeRepository().purgeStore('store-1', 'delivery-1')).toBe(true);
    const at = (name: string, method = 'deleteMany') => calls.findIndex((c) => c.model === name && c.method === method);
    for (const name of ['stockLoss', 'stockPurchasePayment', 'stockPurchaseLine', 'stockPurchase', 'supplierTerms']) {
      expect(at(name), name).toBeGreaterThan(-1);
      expect(calls[at(name)]!.where, name).toEqual({ storeId: 'store-1' });
      expect(at(name), name).toBeLessThan(at('productVariant'));
      expect(at(name), name).toBeLessThan(at('store', 'delete'));
    }
    expect(at('stockPurchaseLine')).toBeLessThan(at('stockPurchase'));
    expect(at('stockPurchasePayment')).toBeLessThan(at('stockPurchase'));
  });

  it('deletes the store’s cash balances and settings before the store', async () => {
    calls.length = 0;
    expect(await new ShopifyPrivacyPurgeRepository().purgeStore('store-1', 'delivery-1')).toBe(true);
    const at = (name: string, method = 'deleteMany') => calls.findIndex((c) => c.model === name && c.method === method);
    for (const name of ['cashBalance', 'cashSettings']) {
      expect(at(name), name).toBeGreaterThan(-1);
      expect(calls[at(name)]!.where, name).toEqual({ storeId: 'store-1' });
      expect(at(name), name).toBeLessThan(at('store', 'delete'));
    }
  });

  it('deletes the store’s expenses, their payments first and their groups last, before the store', async () => {
    calls.length = 0;
    expect(await new ShopifyPrivacyPurgeRepository().purgeStore('store-1', 'delivery-1')).toBe(true);
    const at = (name: string, method = 'deleteMany') => calls.findIndex((c) => c.model === name && c.method === method);
    const order = ['expensePayment', 'expenseVersion', 'expense', 'expenseGroup', 'expenseDepartment'];
    for (const name of order) {
      expect(at(name), name).toBeGreaterThan(-1);
      expect(calls[at(name)]!.where, name).toEqual({ storeId: 'store-1' });
      expect(at(name), name).toBeLessThan(at('store', 'delete'));
    }
    expect(order.map((name) => at(name))).toEqual([...order.map((name) => at(name))].sort((a, b) => a - b));
  });
});
