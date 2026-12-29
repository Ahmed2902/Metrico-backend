import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays } from '../../lib/store-dates.js';
import type { DemoPurchaseVariant } from './demo.purchases.js';

/**
 * Stock that was lost or damaged (docs/STOCK_LOSSES.md): two pieces found damaged, at what the last stock order made them cost, and one
 * that is missing, with a cost the merchant typed. With a courier the box of each order is a cost and an expense too, so the warning about
 * packaging that counts twice shows; without one the printed boxes that were bought as stock are in no cost, and the other warning does.
 */
export async function seedDemoStockLosses(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; id: (key: string) => string; damaged: DemoPurchaseVariant; lost: DemoPurchaseVariant; averagePrice: number; scenario: 'courier' | 'no-courier' }) {
  const { storeId, currencyCode, today, id } = input;
  await client.stockLoss.createMany({
    data: [
      { id: id('stock-loss:damaged'), storeId, date: addDateDays(today, -3), variantId: input.damaged.variantId, units: 2, reason: 'DAMAGED', unitCost: input.damaged.unitCost, currencyCode, notes: 'Water in the storage room.' },
      { id: id('stock-loss:lost'), storeId, date: addDateDays(today, -20), variantId: input.lost.variantId, units: 1, reason: 'LOST', unitCost: input.lost.unitCost, costTyped: true, currencyCode, notes: 'Missing when we counted.' },
    ],
  });
  if (input.scenario === 'courier')
    await client.costItem.create({
      data: { storeId, itemKey: id('cost-item:box'), version: 1, name: 'Printed box', category: 'OPERATIONS', basis: 'PER_ORDER', amount: Math.max(0.01, Math.round(input.averagePrice * 0.4) / 100), currencyCode, effectiveFrom: new Date(`${addDateDays(today, -20)}T00:00:00Z`), notes: 'One for each order.' },
    });
}
