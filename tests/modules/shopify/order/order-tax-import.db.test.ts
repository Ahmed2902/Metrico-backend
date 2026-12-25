import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { prisma } from '../../../../src/lib/prisma.js';
import { ShopifyOrderRepository } from '../../../../src/modules/shopify/order/shopify-order.repository.js';
import type { ShopifyImportedOrder } from '../../../../src/modules/shopify/order/shopify-order.types.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const money = (amount: string) => ({ shopMoney: { amount, currencyCode: 'EGP' }, presentmentMoney: { amount, currencyCode: 'EGP' } });

/** Only what needs a real database: the new columns, and that an import without the fields leaves them alone. */
describeDatabase('the tax columns of an order', () => {
  it('stores the fields, and keeps them when a later import does not have them', async () => {
    const storeId = randomUUID();
    await prisma.store.create({ data: { id: storeId, shopifyShopId: `tax-${storeId}`, name: 'Tax', myshopifyDomain: `tax-${storeId}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
    const line = {
      id: 'gid://shopify/LineItem/1', title: 'Shirt', quantity: 2, currentQuantity: 2, requiresShipping: true, restockable: true, originalUnitPriceSet: money('114.00'),
      originalTotalSet: money('228.00'), discountedTotalSet: money('228.00'), discountedUnitPriceAfterAllDiscountsSet: money('114.00'), totalDiscountSet: money('0'), discountAllocations: [],
    };
    const order = {
      id: 'gid://shopify/Order/1', name: '#1', createdAt: '2026-12-01T10:00:00.000Z', test: false, currencyCode: 'EGP', discountCodes: [], refunds: [], lineItems: [line],
      currentSubtotalPriceSet: money('228.00'), currentShippingPriceSet: money('57.00'), currentTotalDiscountsSet: money('0'), currentTotalTaxSet: money('35.00'), currentTotalPriceSet: money('285.00'),
    } as ShopifyImportedOrder;
    const taxLines = [{ priceSet: { shopMoney: { amount: '28.00', currencyCode: 'EGP' } }, channelLiable: false }];
    const repository = new ShopifyOrderRepository();
    const stored = () => prisma.order.findFirstOrThrow({ where: { storeId }, include: { lineItems: true } });
    try {
      await repository.upsertOrderWithLineItems(storeId, order);
      expect(await stored()).toMatchObject({ taxesIncluded: null, currentShippingTaxAmount: null, lineItems: [{ taxLines: null, priceAfterDiscountsBeforeTax: null }] });
      await repository.upsertOrderWithLineItems(storeId, {
        ...order, taxesIncluded: true, lineItems: [{ ...line, taxLines, priceAfterAllDiscountsBeforeTaxesSet: money('200.00') }],
        shippingLines: [{ id: 'gid://shopify/ShippingLine/1', isRemoved: false, taxLines: [{ priceSet: { shopMoney: { amount: '7.00', currencyCode: 'EGP' } } }] }],
      });
      await repository.upsertOrderWithLineItems(storeId, order);
      const after = await stored();
      expect([after.taxesIncluded, Number(after.currentShippingTaxAmount), Number(after.lineItems[0]!.priceAfterDiscountsBeforeTax)]).toEqual([true, 7, 200]);
      expect(after.lineItems[0]!.taxLines).toEqual(taxLines);
    } finally {
      await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
      await prisma.order.deleteMany({ where: { storeId } });
      await prisma.store.delete({ where: { id: storeId } });
    }
  });
});
