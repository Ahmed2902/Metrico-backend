import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { isRolloutEnabled, isRolloutKey, NOT_READY, ORDER_DISCOUNT_NET, ROLLOUT_KEYS, SALES_WITHOUT_TAX, type RolloutKey } from './feature-flags.js';
import { FeatureFlagRepository } from './feature-flags.repository.js';

/** The orders behind today's reports, and how many of them may have tax that is not read before sales are counted without it. */
const TAX_CHECK_DAYS = 400;
const MAX_UNREAD_TAX_SHARE = 0.01;

/**
 * How many refunded lines of the store since a day could show whether Shopify's refund value holds the tax, and how many show
 * that it does not. It reads order lines, so the orders module provides it (`useRefundTaxCheck`).
 */
export type RefundTaxCheck = (storeId: string, since: Date) => Promise<{ checked: number; contradicting: number }>;

// Without the check nothing is switched on.
const noRefundTaxCheck: RefundTaxCheck = () => Promise.reject(new Error('The refund tax check is not connected'));

export class FeatureFlagService {
  constructor(
    private readonly repository: FeatureFlagRepository,
    private readonly notReadyKeys: typeof NOT_READY = NOT_READY,
    private readonly now: () => Date = () => new Date(),
    private refundTaxCheck: RefundTaxCheck = noRefundTaxCheck,
  ) {}

  useRefundTaxCheck(check: RefundTaxCheck) {
    this.refundTaxCheck = check;
  }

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
    // The count is in every answer: a refusal shows whether the order history has to be read again, and after a yes the orders that are
    // left still make the sales of their period Unknown.
    const tax = enabled && key === SALES_WITHOUT_TAX ? await this.unreadTax(storeId) : undefined;
    const notReady = this.notReadyKeys[key];
    if (enabled && notReady) throw new AppError(notReady, 409, 'ROLLOUT_NOT_READY', tax);
    if (tax) await this.checkTaxCanBeRead(storeId, tax);
    if (key === ORDER_DISCOUNT_NET) await this.checkNotInUse(storeId, enabled);
    const change = await this.repository.set(storeId, key, enabled, actorUserId);
    return tax ? { ...change, details: tax } : change;
  }

  /** The discount rule does not move under a stored sales-without-tax, in either direction: that switch has its own check of the orders. */
  private async checkNotInUse(storeId: string, enabled: boolean) {
    const rows = await this.repository.list(storeId);
    if (isRolloutEnabled(rows, SALES_WITHOUT_TAX) && isRolloutEnabled(rows, ORDER_DISCOUNT_NET) !== enabled)
      throw new AppError('Sales without tax are worked out from the price after all discounts. Switch off sales without tax first.', 409, 'ROLLOUT_IN_USE');
  }

  private async unreadTax(storeId: string) {
    const since = new Date(this.now().getTime() - TAX_CHECK_DAYS * 86_400_000);
    const [{ orders, unread }, refunds] = await Promise.all([this.repository.ordersWithUnreadTax(storeId, since), this.refundTaxCheck(storeId, since)]);
    return { orders, unreadOrders: unread, days: TAX_CHECK_DAYS, refundsChecked: refunds.checked, refundsContradicting: refunds.contradicting };
  }

  /** Sales without tax need the discount rule, and orders whose tax was read: every other order would turn a report Unknown. */
  private async checkTaxCanBeRead(storeId: string, tax: { orders: number; unreadOrders: number; days: number; refundsContradicting: number }) {
    if (!(await this.isEnabledOrThrow(storeId, ORDER_DISCOUNT_NET)))
      throw new AppError('Sales without tax are worked out from the price after all discounts. Switch that on first.', 409, 'ROLLOUT_NOT_READY', tax);
    if (tax.unreadOrders > tax.orders * MAX_UNREAD_TAX_SHARE)
      throw new AppError(
        `The tax of ${tax.unreadOrders} of ${tax.orders} orders from the last ${tax.days} days is not read from Shopify yet. Read the order history again first.`,
        409, 'ROLLOUT_NOT_READY', tax,
      );
    if (tax.refundsContradicting > 0)
      throw new AppError(
        'Refunds on this store do not hold their tax the way Metrico reads it, so sales without tax would be wrong. Ask support to check this store.',
        409, 'ROLLOUT_NOT_READY', tax,
      );
  }
}

export const featureFlagService = new FeatureFlagService(new FeatureFlagRepository());
