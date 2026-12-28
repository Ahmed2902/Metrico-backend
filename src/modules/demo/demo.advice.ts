import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays } from '../../lib/store-dates.js';

/** Days ago each piece of advice was marked done (src/demo-dataset-steps.ts). A result is there after seven days. */
export const DEMO_ADVICE_DONE = { raised: 30, restocked: 12, waiting: 3 } as const;

/**
 * The stock of the two products that were restocked, day by day, as the daily capture would have written it. The check of a restock reads
 * it: did the product stay in stock, and did it keep selling.
 */
export async function seedDemoStockHistory(client: PrismaClient, input: { storeId: string; today: string; products: Array<{ variantId: string; available: number; unitsPerDay: number }> }) {
  // Up to the end of the week that is checked. A capture of the last days would be the stock every other page reads.
  const first = DEMO_ADVICE_DONE.restocked + 8;
  const last = DEMO_ADVICE_DONE.restocked - 7;
  await client.inventoryForecastSnapshot.createMany({
    data: input.products.flatMap((product) =>
      Array.from({ length: first - last + 1 }, (_, i) => first - i).map((ago) => ({
        storeId: input.storeId,
        variantId: product.variantId,
        date: new Date(`${addDateDays(input.today, -ago)}T00:00:00Z`),
        state: 'FORECAST' as const,
        status: 'OK',
        available: product.available + Math.round(product.unitsPerDay * ago),
        unitsPerDay: product.unitsPerDay,
        leadTimeDays: 14,
        safetyBufferDays: 7,
        confidence: 'HIGH',
        capturedAt: new Date(`${addDateDays(input.today, -ago)}T03:00:00Z`),
      }))),
  });
}
