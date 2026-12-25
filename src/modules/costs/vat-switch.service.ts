import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { featureFlagService } from '../feature-flags/index.js';
import { refundTaxCheck, shopifyService } from '../shopify/index.js';
import { VatSwitchRepository } from './vat-switch.repository.js';

/** Order imports that began before this did not ask Shopify for the tax. Such a store reads its order history once more. */
const TAX_IS_READ_SINCE = new Date('2026-12-26T00:00:00Z');
const HOUR_MS = 3_600_000;
/** A failed read is tried again on the next daily pass; one that never reported its end is given up after two days. */
const RETRY_AFTER_MS = 20 * HOUR_MS;
const STUCK_AFTER_MS = 48 * HOUR_MS;

export type VatSwitchResult = 'ON' | 'NOT_IMPORTED' | 'READING' | 'READ_FAILED' | 'TAX_NOT_READ' | 'REFUNDS_DISAGREE' | 'DECIDED';

/**
 * Takes VAT out of sales and profit by itself (AHM-326, docs/SALES_WITHOUT_TAX.md, "The switch"): no merchant chooses anything.
 * A store is moved once its orders were read with their tax and its own refunds agree with the rule. Until then its numbers
 * stay as they were. An order without VAT is worked out as before, so the switch is safe for a store that charges none.
 */
export class VatSwitchService {
  constructor(
    private readonly repository: Pick<VatSwitchRepository, 'undecided' | 'orderHistory'> = new VatSwitchRepository(),
    private readonly flags: Pick<typeof featureFlagService, 'taxReadiness' | 'startSalesWithoutTax'> = featureFlagService,
    private readonly refundCheck: typeof refundTaxCheck = refundTaxCheck,
    private readonly shopify: Pick<typeof shopifyService, 'startOrderHistoryBackfill'> = shopifyService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Every store that is not decided yet, one after the other. One store that fails does not hold up the rest. */
  async processAll() {
    const results: Record<string, VatSwitchResult> = {};
    for (const storeId of await this.repository.undecided()) {
      try {
        results[storeId] = await this.process(storeId);
      } catch (err) {
        logger.error({ err, storeId }, 'The VAT rule of a store could not be checked; tried again on the next pass');
      }
    }
    return results;
  }

  async process(storeId: string): Promise<VatSwitchResult> {
    const history = await this.repository.orderHistory(storeId);
    const age = history.attemptAt ? this.now().getTime() - history.attemptAt.getTime() : Infinity;
    if (history.running && age < STUCK_AFTER_MS) return 'READING';
    if (!history.readAt) return 'NOT_IMPORTED';

    const tax = await this.flags.taxReadiness(storeId);
    if (!tax.ready) {
      if (history.readAt >= TAX_IS_READ_SINCE) return this.held(storeId, 'TAX_NOT_READ', tax);
      if (age < RETRY_AFTER_MS) return 'READING';
      return this.readAgain(storeId);
    }
    const refunds = await this.refundCheck(storeId, tax.since);
    if (refunds.contradicting > 0) return this.held(storeId, 'REFUNDS_DISAGREE', refunds);

    if (!(await this.flags.startSalesWithoutTax(storeId))) return 'DECIDED';
    logger.info({ storeId, orders: tax.orders, unreadOrders: tax.unreadOrders, refundsChecked: refunds.checked }, 'Sales and profit are now worked out without VAT');
    return 'ON';
  }

  private async readAgain(storeId: string): Promise<VatSwitchResult> {
    try {
      await this.shopify.startOrderHistoryBackfill(storeId);
      logger.info({ storeId }, 'Reading the order history again, now with its VAT');
      return 'READING';
    } catch (err) {
      logger.warn({ storeId, code: err instanceof AppError ? err.code : 'ERROR' }, 'The order history could not be read again for its VAT');
      return 'READ_FAILED';
    }
  }

  private held(storeId: string, reason: 'TAX_NOT_READ' | 'REFUNDS_DISAGREE', counts: object): VatSwitchResult {
    logger.warn({ storeId, reason, ...counts }, 'VAT stays inside sales and profit for this store');
    return reason;
  }
}

export const vatSwitchService = new VatSwitchService();
