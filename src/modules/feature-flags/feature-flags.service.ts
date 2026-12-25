import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { isRolloutEnabled, isRolloutKey, NOT_READY, ROLLOUT_KEYS, type RolloutKey } from './feature-flags.js';
import { FeatureFlagRepository } from './feature-flags.repository.js';

export class FeatureFlagService {
  constructor(private readonly repository: FeatureFlagRepository) {}

  /** Every registered key with its effective state; an unset key has its default. */
  async list(storeId: string): Promise<Record<RolloutKey, boolean>> {
    const rows = await this.repository.list(storeId);
    return Object.fromEntries(
      ROLLOUT_KEYS.map((key) => [key, isRolloutEnabled(rows, key)]),
    ) as Record<RolloutKey, boolean>;
  }

  /**
   * Server-side check for owning services. Falls back to the default of the key if the state
   * cannot be read. It does not replace role or plan checks.
   */
  async isEnabled(storeId: string, key: string): Promise<boolean> {
    if (!isRolloutKey(key)) return false;
    try {
      return isRolloutEnabled(await this.repository.list(storeId), key);
    } catch (err) {
      logger.warn({ err, key }, 'Feature flag read failed; using the default');
      return isRolloutEnabled(null, key);
    }
  }

  /**
   * The same check for a service where "off" would silently change a number, such as costs that would disappear from profit.
   * A state that cannot be read is an error there, not "off".
   */
  async isEnabledOrThrow(storeId: string, key: RolloutKey): Promise<boolean> {
    return isRolloutEnabled(await this.repository.list(storeId), key);
  }

  async set(storeId: string, key: string, enabled: boolean, actorUserId: string | null) {
    if (!isRolloutKey(key)) throw new AppError('Unknown rollout key', 400, 'UNKNOWN_ROLLOUT_KEY');
    const notReady = NOT_READY[key];
    if (enabled && notReady) throw new AppError(notReady, 409, 'ROLLOUT_NOT_READY');
    return this.repository.set(storeId, key, enabled, actorUserId);
  }
}

export const featureFlagService = new FeatureFlagService(new FeatureFlagRepository());
