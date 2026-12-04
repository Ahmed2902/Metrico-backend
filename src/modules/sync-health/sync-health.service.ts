import { AD_PROVIDERS, connectionFor } from '../ad-connections/ad-connection.js';
import { AppError } from '../../errors/app-error.js';
import { INTEGRATION_DAILY_CAP_BYTES, syncHealth } from '../usage-budget/usage-budget.policy.js';
import {
  usageBudgetService,
  type UsageBudgetService,
} from '../usage-budget/usage-budget.service.js';
import { SyncHealthRepository } from './sync-health.repository.js';

export type SyncAlert = 'NEVER_SYNCED' | 'STALE' | 'NOT_ACTIVE' | 'BUDGET_PAUSED';

const PROVIDERS = ['SHOPIFY', ...AD_PROVIDERS] as const;

export class SyncHealthService {
  constructor(
    private readonly repository: SyncHealthRepository,
    private readonly budget: Pick<UsageBudgetService, 'todayByProvider'> = usageBudgetService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Store-scoped sync freshness and budget state. Only connected integrations are listed. */
  async read(storeId: string) {
    const store = await this.repository.storeConnections(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const usage = await this.budget.todayByProvider(storeId);
    const now = this.now();

    const integrations = PROVIDERS.flatMap((provider) => {
      const connection =
        provider === 'SHOPIFY' ? store.shopifyConnection : connectionFor(store, provider);
      if (!connection) return [];
      const health = syncHealth(connection.lastSyncedAt, now);
      const bytes = usage.providers.find((p) => p.provider === provider)?.bytes ?? 0;
      const alerts: SyncAlert[] = [];
      if (connection.status !== 'ACTIVE') alerts.push('NOT_ACTIVE');
      if (health.freshness === 'NEVER_SYNCED') alerts.push('NEVER_SYNCED');
      if (health.freshness === 'STALE') alerts.push('STALE');
      if (bytes >= INTEGRATION_DAILY_CAP_BYTES) alerts.push('BUDGET_PAUSED');
      return [
        {
          provider,
          connectionStatus: connection.status,
          freshness: health.freshness,
          lastSuccessAt: health.lastSuccessAt,
          suppressRecommendations: health.suppressRecommendations,
          bytesToday: bytes,
          alerts,
        },
      ];
    });

    return {
      day: usage.day,
      integrations,
      // Supabase plan usage stays Unknown until official telemetry exists; never zero.
      supabase: usage.supabase,
      alertCount: integrations.reduce((n, i) => n + i.alerts.length, 0),
    };
  }
}

export const syncHealthService = new SyncHealthService(new SyncHealthRepository());
