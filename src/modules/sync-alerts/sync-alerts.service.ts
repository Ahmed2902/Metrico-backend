import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { INTEGRATION_DAILY_CAP_BYTES, syncHealth, usageBudgetService, type UsageBudgetService } from '../usage-budget/index.js';
import { sendSyncAlertEmail, type SyncAlertSender } from './sync-alerts.email.js';
import { syncAlertsRepository, type NoticeKey, type SyncAlertsRepository } from './sync-alerts.repository.js';

type StoreRow = Awaited<ReturnType<SyncAlertsRepository['storeBatch']>>[number];

export type SyncAlertRun = { stores: number; alertedStores: number; conditions: number; emailsSent: number; emailsFailed: number; alreadySentToday: number };

const BATCH = 100;
/** A stop for a runaway: no single run sends more emails than this. The rest wait for the next run. */
const MAX_EMAILS_PER_RUN = 500;

export class SyncAlertsService {
  constructor(
    private readonly repository: SyncAlertsRepository = syncAlertsRepository,
    private readonly budget: Pick<UsageBudgetService, 'todayByProvider'> = usageBudgetService,
    private readonly send: SyncAlertSender = sendSyncAlertEmail,
    private readonly operatorEmail: () => string | undefined = () => env.OPERATOR_ALERT_EMAIL,
  ) {}

  /**
   * What is wrong with one store's connections right now.
   *  - REAUTH_REQUIRED: the connection needs the merchant to reconnect it.
   *  - STALE, BUDGET_PAUSED, IMPORT_FAILED: only for a connection that is otherwise ACTIVE, so one cause is one alert.
   * A connection that has never synced is not alerted: it is still starting up.
   */
  async conditions(store: StoreRow, now: Date): Promise<NoticeKey[]> {
    const usage = await this.budget.todayByProvider(store.id);
    const found: NoticeKey[] = [];
    const connections = [
      ...(store.shopifyConnection ? [{ provider: 'SHOPIFY', ...store.shopifyConnection, run: { shopifyConnectionId: store.shopifyConnection.id } as const }] : []),
      ...store.adConnections.map((c) => ({ provider: c.provider as string, id: c.id, status: c.status, lastSyncedAt: c.lastSyncedAt, run: { adConnectionId: c.id } as const })),
    ];
    for (const connection of connections) {
      if (connection.status === 'REAUTH_REQUIRED') {
        found.push({ provider: connection.provider, condition: 'REAUTH_REQUIRED' });
        continue;
      }
      if (connection.status !== 'ACTIVE') continue;
      if (syncHealth(connection.lastSyncedAt, now).freshness === 'STALE') found.push({ provider: connection.provider, condition: 'STALE' });
      if ((usage.providers.find((p) => p.provider === connection.provider)?.bytes ?? 0) >= INTEGRATION_DAILY_CAP_BYTES) found.push({ provider: connection.provider, condition: 'BUDGET_PAUSED' });
      if (await this.repository.lastImportFailed(connection.run)) found.push({ provider: connection.provider, condition: 'IMPORT_FAILED' });
    }
    for (const courier of store.courierConnections) if (courier.status === 'REAUTH_REQUIRED') found.push({ provider: courier.provider, condition: 'REAUTH_REQUIRED' });
    return found;
  }

  /**
   * Emails Owners and Admins (and the operator, when OPERATOR_ALERT_EMAIL is set) about conditions they have not been told about
   * today. Run it from the daily maintenance sweep; running it again the same day sends nothing new.
   */
  async processDaily(now = new Date()): Promise<SyncAlertRun> {
    const day = now.toISOString().slice(0, 10);
    const run: SyncAlertRun = { stores: 0, alertedStores: 0, conditions: 0, emailsSent: 0, emailsFailed: 0, alreadySentToday: 0 };
    let after: string | null = null;
    for (;;) {
      const batch = await this.repository.storeBatch(after, BATCH);
      if (batch.length === 0) break;
      after = batch[batch.length - 1]!.id;
      for (const store of batch) {
        if (run.emailsSent >= MAX_EMAILS_PER_RUN) return run;
        run.stores += 1;
        try {
          await this.processStore(store, day, now, run);
        } catch (error) {
          logger.error({ storeId: store.id, error: error instanceof Error ? error.message : String(error) }, 'Sync alert check failed for a store');
        }
      }
      if (batch.length < BATCH) break;
    }
    return run;
  }

  private async processStore(store: StoreRow, day: string, now: Date, run: SyncAlertRun) {
    const found = await this.conditions(store, now);
    if (found.length === 0) return;
    const fresh = await this.repository.claim(store.id, day, found);
    run.alreadySentToday += found.length - fresh.length;
    if (fresh.length === 0) return;

    const recipients = (await this.repository.recipients(store.id)).map((r) => ({ to: r.email, operator: false }));
    const operator = this.operatorEmail()?.toLowerCase();
    const targets = operator && !recipients.some((r) => r.to === operator) ? [...recipients, { to: operator, operator: true }] : recipients;
    if (targets.length === 0) {
      await this.repository.release(store.id, day, fresh);
      return;
    }
    let delivered = 0;
    for (const target of targets) {
      try {
        await this.send({ to: target.to, storeName: store.name, myshopifyDomain: store.myshopifyDomain, day, alerts: fresh, operator: target.operator });
        delivered += 1;
        run.emailsSent += 1;
      } catch (error) {
        run.emailsFailed += 1;
        logger.warn({ storeId: store.id, error: error instanceof Error ? error.message : String(error) }, 'Sync alert email was not sent');
      }
    }
    // Nobody got it: take the notice back so the next run tries again instead of staying quiet for a day.
    if (delivered === 0) await this.repository.release(store.id, day, fresh);
    else {
      run.alertedStores += 1;
      run.conditions += fresh.length;
    }
  }
}

export const syncAlertsService = new SyncAlertsService();
