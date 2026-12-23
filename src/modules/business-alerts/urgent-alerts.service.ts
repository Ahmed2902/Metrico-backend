import { logger } from '../../lib/logger.js';
import { storeDate } from '../../lib/store-dates.js';
import { adFundsService, spendTodayService } from '../ads/index.js';
import { guardrailsService } from '../business-performance/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { findingsService, type FindingDraftSource } from '../intelligence/index.js';
import { readRefusalsToday } from '../shipments/index.js';
import { syncAlertsRepository, type SyncAlertsRepository } from '../sync-alerts/index.js';
import { BUSINESS_ALERTS_FLAG, weekKey } from './alert-keys.js';
import { evaluateUrgentAlerts, isQuietHour, urgentFindingDrafts, type UrgentAlertInput, type UrgentAlertType } from './urgent-alert-rules.js';
import { sendUrgentAlertEmail, type UrgentAlertSender } from './urgent-alerts.email.js';
import { urgentAlertsRepository, type UrgentAlertSettingsValue, type UrgentAlertsRepository } from './urgent-alerts.repository.js';

const BATCH = 100;
const HOUR_MS = 3_600_000;
/** Longest quiet time plus some room to retry. Older than this, it is no longer urgent. */
const EXPIRES_AFTER_MS = 24 * HOUR_MS;
const SEND_LEASE_MS = 15 * 60_000;
const RECENT = 20;

const SETTING: Record<UrgentAlertType, keyof UrgentAlertSettingsValue> = { SPEND_NO_ORDERS: 'adsNoOrders', AD_FUNDS: 'adFunds', REFUSALS: 'refusals', GUARDRAIL: 'guardrails' };
type AlertStore = { id: string; name: string; myshopifyDomain: string; ianaTimezone: string };
export type UrgentAlertRun = { stores: number; enabledStores: number; raised: number; emailsSent: number; emailsFailed: number };

const localHour = (now: Date, timeZone: string) => Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));

/** Reads what the checks need. Stored data only: no ad platform, Shopify or courier is called. A failed read throws. */
export async function readUrgentInput(storeId: string, timeZone: string, now: Date): Promise<UrgentAlertInput> {
  const day = storeDate(now, timeZone);
  const [spendToday, funds, refusals, guardrails] = await Promise.all([
    spendTodayService.read(storeId, now),
    adFundsService.read(storeId, now),
    readRefusalsToday(storeId, now),
    guardrailsService.read(storeId, { days: 30 }),
  ]);
  return { day, week: weekKey(new Date(`${day}T12:00:00.000Z`)), spendToday, funds: funds.accounts, refusals, guardrails: guardrails.items };
}

/** The hourly check (AHM-299). A store takes part when it turned business alerts on. */
export class UrgentAlertsService {
  constructor(
    private readonly repository: UrgentAlertsRepository = urgentAlertsRepository,
    private readonly people: Pick<SyncAlertsRepository, 'recipients'> = syncAlertsRepository,
    private readonly send: UrgentAlertSender = sendUrgentAlertEmail,
    private readonly enabled: (storeId: string) => Promise<boolean> = (storeId) => featureFlagService.isEnabled(storeId, BUSINESS_ALERTS_FLAG),
    private readonly inputFor: (storeId: string, timeZone: string, now: Date) => Promise<UrgentAlertInput> = readUrgentInput,
    private readonly refreshFindings: (storeId: string) => Promise<void> = (storeId) => findingsService.requestRecompute(storeId),
  ) {}

  async processHourly(now = new Date()): Promise<UrgentAlertRun> {
    const run: UrgentAlertRun = { stores: 0, enabledStores: 0, raised: 0, emailsSent: 0, emailsFailed: 0 };
    let after: string | null = null;
    for (;;) {
      const batch: AlertStore[] = await this.repository.storeBatch(after, BATCH);
      for (const store of batch) {
        run.stores += 1;
        try {
          if (!(await this.enabled(store.id))) continue;
          run.enabledStores += 1;
          await this.processStore(store, now, run);
        } catch (error) {
          logger.error({ storeId: store.id, error: error instanceof Error ? error.message : String(error) }, 'Urgent alert check failed for a store');
        }
      }
      if (batch.length < BATCH) return run;
      after = batch[batch.length - 1]!.id;
    }
  }

  private async processStore(store: AlertStore, now: Date, run: UrgentAlertRun) {
    const settings = await this.repository.settings(store.id);
    await this.repository.expire(store.id, new Date(now.getTime() - EXPIRES_AFTER_MS));
    let failure: unknown = null;
    try {
      const wanted = evaluateUrgentAlerts(await this.inputFor(store.id, store.ianaTimezone, now)).filter((a) => settings[SETTING[a.type]]);
      const raised = await this.repository.record(store.id, wanted, now);
      run.raised += raised;
      if (raised > 0) await this.refreshFindings(store.id);
    } catch (error) {
      // What was raised earlier still goes out, for example at the end of quiet hours.
      failure = error;
    }
    // Raised during quiet hours: it waits, and the first run after them sends it.
    if (!isQuietHour(localHour(now, store.ianaTimezone), settings.quietFromHour, settings.quietToHour)) await this.sendWaiting(store, settings, now, run);
    if (failure) throw failure;
  }

  private async sendWaiting(store: AlertStore, settings: UrgentAlertSettingsValue, now: Date, run: UrgentAlertRun) {
    const claimed = await this.repository.claim(store.id, now, new Date(now.getTime() - SEND_LEASE_MS));
    // Turned off while it waited: no longer wanted, so it is closed without an email.
    const alerts = claimed.filter((a) => settings[SETTING[a.type]]);
    const dropped = claimed.filter((a) => !settings[SETTING[a.type]]);
    if (dropped.length > 0) await this.repository.drop(store.id, dropped.map((a) => a.id));
    if (alerts.length === 0) return;
    let delivered = 0;
    for (const person of await this.people.recipients(store.id)) {
      try {
        await this.send({ to: person.email, storeName: store.name, myshopifyDomain: store.myshopifyDomain, alerts });
        delivered += 1;
        run.emailsSent += 1;
      } catch (error) {
        run.emailsFailed += 1;
        logger.warn({ storeId: store.id, error: error instanceof Error ? error.message : String(error) }, 'Urgent alert email was not sent');
      }
    }
    // Nobody got it: it goes back to waiting and the next hourly run tries again.
    await this.repository.finish(store.id, alerts.map((a) => a.id), delivered > 0, now);
  }

  async read(storeId: string) {
    const [enabled, settings, recent] = await Promise.all([this.enabled(storeId), this.repository.settings(storeId), this.repository.recent(storeId, RECENT)]);
    return { enabled, settings, recent };
  }

  async save(storeId: string, change: Partial<UrgentAlertSettingsValue>, userId: string | null) {
    await this.repository.saveSettings(storeId, change, userId);
    return this.read(storeId);
  }
}
export const urgentAlertsService = new UrgentAlertsService();

export function createUrgentFindingSource(inputFor: typeof readUrgentInput = readUrgentInput, timeZoneOf: (storeId: string) => Promise<string | null> = (storeId) => urgentAlertsRepository.timeZone(storeId)): FindingDraftSource {
  return async (storeId, now) => {
    const timeZone = await timeZoneOf(storeId);
    return timeZone ? urgentFindingDrafts(await inputFor(storeId, timeZone, now), now) : [];
  };
}
export const urgentFindingSource = createUrgentFindingSource();
