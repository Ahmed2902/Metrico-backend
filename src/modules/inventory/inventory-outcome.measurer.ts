import { Prisma } from '../../generated/prisma/client.js';
import type { OutcomeMeasurer, OutcomeSnapshot } from '../intelligence/index.js';
import { prisma } from '../../lib/prisma.js';
import { dateWindow } from '../../lib/store-dates.js';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

export interface StockOutcomeReader {
  timezone(storeId: string): Promise<string | null>;
  unitsSold(storeId: string, variantId: string, from: Date, to: Date): Promise<number>;
  /** Days with a captured stock figure, and how many of them had nothing available. */
  stockDays(storeId: string, variantId: string, from: string, to: string): Promise<{ observed: number; empty: number }>;
}

export class PrismaStockOutcomeReader implements StockOutcomeReader {
  async timezone(storeId: string) {
    return (await prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } }))?.ianaTimezone ?? null;
  }

  async unitsSold(storeId: string, variantId: string, from: Date, to: Date): Promise<number> {
    const rows = await prisma.$queryRaw<Array<{ units: bigint | null }>>(Prisma.sql`
      SELECT SUM(f."unitsSold") AS "units"
      FROM "OrderLineEconomics" f
      JOIN "Order" o ON o."id" = f."orderId"
      WHERE f."storeId" = ${storeId}::uuid AND f."variantId" = ${variantId}::uuid
        AND f."orderedAt" BETWEEN ${from} AND ${to}
        AND o."isTest" = FALSE AND o."cancelledAt" IS NULL`);
    return Number(rows[0]?.units ?? 0);
  }

  async stockDays(storeId: string, variantId: string, from: string, to: string) {
    const rows = await prisma.inventoryForecastSnapshot.findMany({ where: { storeId, variantId, date: { gte: day(from), lte: day(to) }, available: { not: null } }, select: { available: true } });
    return { observed: rows.length, empty: rows.filter((r) => (r.available ?? 0) <= 0).length };
  }
}

/**
 * Reads one variant's sales and stock over one window, for the restock outcome check (AHM-254): did it run out, and did it keep selling.
 * Stock comes from the daily forecast snapshots, so a day with no snapshot is not guessed.
 */
export function createInventoryOutcomeMeasurer(reader: StockOutcomeReader = new PrismaStockOutcomeReader()): OutcomeMeasurer {
  return {
    actions: ['RESTOCK'],
    async snapshot({ storeId, target, window }): Promise<OutcomeSnapshot> {
      if (target.type !== 'VARIANT' || !target.id) return { window, currency: null, values: {}, caveats: [`A restock on a ${target.type.toLowerCase()} cannot be measured.`] };
      const timezone = (await reader.timezone(storeId)) ?? 'UTC';
      const range = dateWindow(window.from, window.to, timezone);
      const [units, stock] = await Promise.all([reader.unitsSold(storeId, target.id, range.instantFrom, range.instantTo), reader.stockDays(storeId, target.id, window.from, window.to)]);
      return { window, currency: null, values: { unitsSold: units, daysObserved: stock.observed, stockOutDays: stock.observed > 0 ? stock.empty : null }, caveats: [] };
    },
  };
}

export const inventoryOutcomeMeasurer = createInventoryOutcomeMeasurer();
