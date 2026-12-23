import { prisma } from '../../lib/prisma.js';
import type { UrgentAlertDraft } from './urgent-alert-rules.js';

export interface UrgentAlertSettingsValue {
  adsNoOrders: boolean;
  adFunds: boolean;
  refusals: boolean;
  guardrails: boolean;
  quietFromHour: number;
  quietToHour: number;
}
export const DEFAULT_URGENT_ALERT_SETTINGS: UrgentAlertSettingsValue = { adsNoOrders: true, adFunds: true, refusals: true, guardrails: true, quietFromHour: 23, quietToHour: 8 };
const settingsSelect = { adsNoOrders: true, adFunds: true, refusals: true, guardrails: true, quietFromHour: true, quietToHour: true } as const;

export class UrgentAlertsRepository {
  async settings(storeId: string): Promise<UrgentAlertSettingsValue> {
    return (await prisma.urgentAlertSettings.findUnique({ where: { storeId }, select: settingsSelect })) ?? DEFAULT_URGENT_ALERT_SETTINGS;
  }

  saveSettings(storeId: string, change: Partial<UrgentAlertSettingsValue>, userId: string | null): Promise<UrgentAlertSettingsValue> {
    return prisma.urgentAlertSettings.upsert({
      where: { storeId },
      create: { storeId, ...DEFAULT_URGENT_ALERT_SETTINGS, ...change, updatedByUserId: userId },
      update: { ...change, updatedByUserId: userId },
      select: settingsSelect,
    });
  }

  storeBatch(afterId: string | null, take: number) {
    return prisma.store.findMany({
      where: { ...(afterId ? { id: { gt: afterId } } : {}), shopifyConnection: { is: { status: 'ACTIVE' } } },
      orderBy: { id: 'asc' },
      take,
      select: { id: true, name: true, myshopifyDomain: true, ianaTimezone: true },
    });
  }

  /** Keeps the alerts that are new and says how many there were. One already raised for its period is left as it is. */
  async record(storeId: string, alerts: UrgentAlertDraft[], now: Date): Promise<number> {
    if (alerts.length === 0) return 0;
    return (await prisma.urgentAlert.createMany({ data: alerts.map((a) => ({ storeId, ...a, createdAt: now })), skipDuplicates: true })).count;
  }

  expire(storeId: string, before: Date) {
    return prisma.urgentAlert.updateMany({ where: { storeId, status: { in: ['PENDING', 'SENDING'] }, createdAt: { lt: before } }, data: { status: 'EXPIRED', claimedAt: null } });
  }

  /** Takes what is waiting, so two workers never send the same alert. A send that died is taken again after `staleBefore`. */
  async claim(storeId: string, now: Date, staleBefore: Date) {
    const waiting = await prisma.urgentAlert.findMany({
      where: { storeId, OR: [{ status: 'PENDING' }, { status: 'SENDING', claimedAt: { lt: staleBefore } }] },
      orderBy: { createdAt: 'asc' },
      select: { id: true, type: true, dedupeKey: true, headline: true, detail: true, screen: true, status: true, claimedAt: true },
    });
    const mine = [];
    for (const alert of waiting) {
      const taken = await prisma.urgentAlert.updateMany({ where: { id: alert.id, storeId, status: alert.status, claimedAt: alert.claimedAt }, data: { status: 'SENDING', claimedAt: now } });
      if (taken.count === 1) mine.push(alert);
    }
    return mine;
  }

  finish(storeId: string, ids: string[], sent: boolean, now: Date) {
    return prisma.urgentAlert.updateMany({ where: { storeId, id: { in: ids }, status: 'SENDING' }, data: sent ? { status: 'SENT', sentAt: now, claimedAt: null } : { status: 'PENDING', claimedAt: null } });
  }

  /** Closes alerts nobody wants any more. */
  drop(storeId: string, ids: string[]) {
    return prisma.urgentAlert.updateMany({ where: { storeId, id: { in: ids } }, data: { status: 'EXPIRED', claimedAt: null } });
  }

  async timeZone(storeId: string) {
    return (await prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } }))?.ianaTimezone ?? null;
  }

  recent(storeId: string, take: number) {
    return prisma.urgentAlert.findMany({ where: { storeId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take, select: { id: true, type: true, headline: true, detail: true, screen: true, status: true, createdAt: true, sentAt: true } });
  }
}
export const urgentAlertsRepository = new UrgentAlertsRepository();
