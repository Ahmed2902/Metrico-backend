import { prisma } from '../../lib/prisma.js';
import type { Forecast } from './forecast.model.js';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const iso = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
const RETENTION_DAYS = 400;

export interface ForecastSnapshotInput {
  variantId: string;
  forecast: Forecast;
}

/** Daily forecast snapshots, for the trend and for findings. */
export class ForecastRepository {
  /** Replaces the store's snapshots for one store-local day, so capturing twice in a day keeps the latest. Also drops snapshots older than the retention. */
  async replaceDay(storeId: string, date: string, rows: readonly ForecastSnapshotInput[], addDays: (date: string, n: number) => string) {
    await prisma.$transaction([
      prisma.inventoryForecastSnapshot.deleteMany({ where: { storeId, date: day(date) } }),
      prisma.inventoryForecastSnapshot.createMany({
        data: rows.map(({ variantId, forecast: f }) => ({
          storeId,
          variantId,
          date: day(date),
          state: f.state,
          status: f.status,
          available: f.stock?.available ?? null,
          incoming: f.stock?.incoming ?? null,
          unitsPerDay: f.unitsPerDay,
          daysOfCover: f.daysOfCover,
          reorderPoint: f.reorderPoint,
          stockOutDate: f.stockOutDate ? day(f.stockOutDate) : null,
          reorderDate: f.reorderDate ? day(f.reorderDate) : null,
          leadTimeDays: f.planning.leadTimeDays,
          safetyBufferDays: f.planning.safetyBufferDays,
          confidence: f.confidence?.level ?? null,
        })),
      }),
      prisma.inventoryForecastSnapshot.deleteMany({ where: { storeId, date: { lt: day(addDays(date, -RETENTION_DAYS)) } } }),
    ]);
    return rows.length;
  }

  /** The newest snapshots of one variant, newest first. */
  async history(storeId: string, variantId: string, limit: number) {
    const rows = await prisma.inventoryForecastSnapshot.findMany({
      where: { storeId, variantId },
      orderBy: { date: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      date: iso(r.date)!,
      state: r.state,
      status: r.status,
      available: r.available,
      incoming: r.incoming,
      unitsPerDay: r.unitsPerDay === null ? null : Number(r.unitsPerDay),
      daysOfCover: r.daysOfCover === null ? null : Number(r.daysOfCover),
      reorderPoint: r.reorderPoint,
      stockOutDate: iso(r.stockOutDate),
      reorderDate: iso(r.reorderDate),
      leadTimeDays: r.leadTimeDays,
      safetyBufferDays: r.safetyBufferDays,
      confidence: r.confidence,
    }));
  }

  /** The most recent day with snapshots and how many it holds, so a reader can say how fresh the stored trend is. */
  async latest(storeId: string) {
    const row = await prisma.inventoryForecastSnapshot.findFirst({ where: { storeId }, orderBy: { date: 'desc' }, select: { date: true, capturedAt: true } });
    return row ? { date: iso(row.date)!, capturedAt: row.capturedAt } : null;
  }
}
