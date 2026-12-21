import { logger } from '../../lib/logger.js';
import { analyticsWorkspace, productLeaderboardService } from '../analytics/index.js';
import { brainService } from '../business-knowledge/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { syncAlertsRepository, type SyncAlertsRepository } from '../sync-alerts/index.js';
import { evaluateBusinessAlerts, type BusinessAlertInput } from './business-alert-rules.js';
import { sendBusinessAlertEmail, type BusinessAlertSender } from './business-alerts.email.js';

export const BUSINESS_ALERTS_FLAG = 'business-alerts';
const BATCH = 100;
const MAX_EMAILS_PER_RUN = 500;
type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** ISO week id, e.g. 2026-W52. An alert is sent at most once per condition per week, so a standing problem is not a daily email. */
export function weekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNumber = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNumber);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export type BusinessAlertRun = { stores: number; enabledStores: number; alertedStores: number; alerts: number; emailsSent: number; emailsFailed: number };

export class BusinessAlertsService {
  constructor(
    private readonly repository: SyncAlertsRepository = syncAlertsRepository,
    private readonly send: BusinessAlertSender = sendBusinessAlertEmail,
    private readonly enabled: (storeId: string) => Promise<boolean> = (storeId) => featureFlagService.isEnabled(storeId, BUSINESS_ALERTS_FLAG),
    private readonly inputFor: (storeId: string) => Promise<BusinessAlertInput> = readInput,
  ) {}

  async processDaily(now = new Date()): Promise<BusinessAlertRun> {
    const week = weekKey(now);
    const run: BusinessAlertRun = { stores: 0, enabledStores: 0, alertedStores: 0, alerts: 0, emailsSent: 0, emailsFailed: 0 };
    let after: string | null = null;
    for (;;) {
      const batch = await this.repository.storeBatch(after, BATCH);
      if (batch.length === 0) break;
      after = batch[batch.length - 1]!.id;
      for (const store of batch) {
        if (run.emailsSent >= MAX_EMAILS_PER_RUN) return run;
        run.stores += 1;
        try {
          if (!(await this.enabled(store.id))) continue;
          run.enabledStores += 1;
          await this.processStore(store, week, run);
        } catch (error) {
          logger.error({ storeId: store.id, error: error instanceof Error ? error.message : String(error) }, 'Business alert check failed for a store');
        }
      }
      if (batch.length < BATCH) break;
    }
    return run;
  }

  private async processStore(store: { id: string; name: string; myshopifyDomain: string }, week: string, run: BusinessAlertRun) {
    const alerts = evaluateBusinessAlerts(await this.inputFor(store.id));
    if (alerts.length === 0) return;
    const keys = alerts.map((a) => ({ provider: 'STORE', condition: a.condition }));
    const fresh = await this.repository.claim(store.id, week, keys);
    const toSend = alerts.filter((a) => fresh.some((k) => k.condition === a.condition));
    if (toSend.length === 0) return;
    const recipients = await this.repository.recipients(store.id);
    let delivered = 0;
    for (const recipient of recipients) {
      try {
        await this.send({ to: recipient.email, storeName: store.name, myshopifyDomain: store.myshopifyDomain, week, alerts: toSend });
        delivered += 1;
        run.emailsSent += 1;
      } catch (error) {
        run.emailsFailed += 1;
        logger.warn({ storeId: store.id, error: error instanceof Error ? error.message : String(error) }, 'Business alert email was not sent');
      }
    }
    // Nobody got it: take the notices back so the next run tries again.
    if (delivered === 0) await this.repository.release(store.id, week, fresh);
    else {
      run.alertedStores += 1;
      run.alerts += toSend.length;
    }
  }
}

async function readInput(storeId: string): Promise<BusinessAlertInput> {
  const query = { days: 7 } as never;
  const [overview, products, brain] = await Promise.all([
    analyticsWorkspace.overview(storeId, query) as unknown as Promise<Raw>,
    productLeaderboardService.read(storeId, { ...(query as object), limit: 100 } as never) as unknown as Promise<Raw>,
    brainService.read(storeId).catch(() => null),
  ]);
  const metric = (key: string): Raw => (overview.metrics?.[key] ?? {}) as Raw;
  const known = (key: string) => (metric(key).state === 'UNKNOWN' ? null : num(metric(key).value));
  const goals = ((brain?.sections as unknown as Raw)?.GOALS?.value ?? {}) as Raw;
  return {
    currency: typeof overview.currency === 'string' ? overview.currency : null,
    orders: { value: known('orders'), previous: num(metric('orders').previous), changePct: num(metric('orders').change) },
    adSpend: { value: known('adSpend') },
    blendedRoas: { value: known('blendedRoas') },
    targetRoas: num(goals.targetRoas),
    products: ((products.items ?? []) as Raw[]).map((row) => ({ title: row.product?.title ?? null, advice: row.advice ?? null })),
  };
}

export const businessAlertsService = new BusinessAlertsService();
