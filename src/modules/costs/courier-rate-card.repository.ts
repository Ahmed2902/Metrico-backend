import { prisma } from '../../lib/prisma.js';
import type { RateCardRow, RateSet } from './courier-rate-card.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));
const set = (row: { deliveryFee: { toString(): string } | null; returnFee: { toString(): string } | null; codFlat: { toString(): string } | null; codPercent: { toString(): string } | null }): RateSet => ({
  deliveryFee: num(row.deliveryFee),
  returnFee: num(row.returnFee),
  codFlat: num(row.codFlat),
  codPercent: num(row.codPercent),
});

export type StoredRateCard = RateCardRow & { createdAt: Date; createdByUserId: string | null };

export class CourierRateCardRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  async hasActiveCourier(storeId: string): Promise<boolean> {
    return (await prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } })) > 0;
  }

  /** Every card the store has had, oldest first. */
  async cards(storeId: string): Promise<StoredRateCard[]> {
    const rows = await prisma.courierRateCard.findMany({ where: { storeId }, include: { regions: true }, orderBy: { effectiveFrom: 'asc' } });
    return rows.map((row) => ({
      id: row.id,
      currencyCode: row.currencyCode,
      effectiveFrom: row.effectiveFrom,
      effectiveUntil: row.effectiveUntil,
      defaults: set(row),
      regions: Object.fromEntries(row.regions.map((r) => [r.regionKey, set(r)])),
      createdAt: row.createdAt,
      createdByUserId: row.createdByUserId,
    }));
  }

  /** Closes the card in force and adds the next, together. */
  async append(
    storeId: string,
    data: { currencyCode: string; defaults: RateSet; regions: Array<{ regionKey: string } & RateSet>; effectiveFrom: Date; createdByUserId: string | null },
    closeId: string | null,
  ) {
    await prisma.$transaction(async (tx) => {
      if (closeId) await tx.courierRateCard.update({ where: { id: closeId }, data: { effectiveUntil: data.effectiveFrom } });
      await tx.courierRateCard.create({
        data: {
          storeId,
          currencyCode: data.currencyCode,
          deliveryFee: data.defaults.deliveryFee,
          returnFee: data.defaults.returnFee,
          codFlat: data.defaults.codFlat,
          codPercent: data.defaults.codPercent,
          effectiveFrom: data.effectiveFrom,
          createdByUserId: data.createdByUserId,
          regions: { create: data.regions.map((r) => ({ regionKey: r.regionKey, deliveryFee: r.deliveryFee, returnFee: r.returnFee, codFlat: r.codFlat, codPercent: r.codPercent })) },
        },
      });
    });
  }
}
