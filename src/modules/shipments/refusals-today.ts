import { AppError } from '../../errors/app-error.js';
import { prisma } from '../../lib/prisma.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { normaliseReturnReason } from './return-reasons.js';

/** Days of history before an average means anything. */
export const REFUSALS_MIN_HISTORY_DAYS = 7;
export const REFUSALS_AVERAGE_DAYS = 30;

export interface RefusalEvent {
  shipmentId: string;
  occurredAt: Date;
  reason: string | null;
}
export interface RefusalsToday {
  courierConnected: boolean;
  today: number | null;
  /** Refusals a day over the days before today. Null without enough courier history to average. */
  dailyAverage: number | null;
  averageOverDays: number;
}

/** Parcels refused at the door, by the courier's own reason. A parcel counts once a day, however many times the courier reports it. Pure. */
export function summariseRefusals(events: RefusalEvent[], firstEventAt: Date | null, today: string, timeZone: string): Omit<RefusalsToday, 'courierConnected'> {
  const perDay = new Map<string, Set<string>>();
  for (const event of events) {
    if (normaliseReturnReason(event.reason) !== 'REJECTED_AT_DOOR') continue;
    const day = storeDate(event.occurredAt, timeZone);
    perDay.set(day, (perDay.get(day) ?? new Set()).add(event.shipmentId));
  }
  const history = firstEventAt ? Math.round((Date.parse(today) - Date.parse(storeDate(firstEventAt, timeZone))) / 86_400_000) : 0;
  const days = Math.min(REFUSALS_AVERAGE_DAYS, history);
  const earliest = addDateDays(today, -days);
  const before = [...perDay].filter(([day]) => day >= earliest && day < today).reduce((sum, [, ids]) => sum + ids.size, 0);
  return { today: perDay.get(today)?.size ?? 0, dailyAverage: days >= REFUSALS_MIN_HISTORY_DAYS ? before / days : null, averageOverDays: days };
}

/** Today's refusals against the store's usual day (AHM-299). Read-only; no buyer or driver data leaves it. */
export async function readRefusalsToday(storeId: string, now = new Date()): Promise<RefusalsToday> {
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } });
  if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
  if ((await prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } })) === 0) return { courierConnected: false, today: null, dailyAverage: null, averageOverDays: 0 };
  const today = storeDate(now, store.ianaTimezone);
  const window = dateWindow(addDateDays(today, -REFUSALS_AVERAGE_DAYS), today, store.ianaTimezone);
  const live = { storeId, shipment: { successorShipmentId: null } };
  const [rows, first] = await Promise.all([
    prisma.courierShipmentEvent.findMany({
      where: { ...live, status: { in: ['EXCEPTION', 'DELIVERY_FAILED'] }, occurredAt: { gte: window.instantFrom, lte: window.instantTo } },
      select: { shipmentId: true, occurredAt: true, evidence: true },
    }),
    prisma.courierShipmentEvent.findFirst({ where: { storeId }, orderBy: { occurredAt: 'asc' }, select: { occurredAt: true } }),
  ]);
  const events = rows.map((r) => {
    const reason = ((r.evidence ?? {}) as Record<string, unknown>).exceptionReason;
    return { shipmentId: r.shipmentId, occurredAt: r.occurredAt, reason: typeof reason === 'string' ? reason : null };
  });
  return { courierConnected: true, ...summariseRefusals(events, first?.occurredAt ?? null, today, store.ianaTimezone) };
}
