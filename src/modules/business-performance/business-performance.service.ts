import { AppError } from '../../errors/app-error.js';
import { deriveOrderFacts, type OrderFacts, type RevenueState } from '../commerce/order-facts.js';
import { buildRevenueTimelines, type TimelineBucket } from '../commerce/revenue-timeline.js';
import { featureFlagService } from '../feature-flags/feature-flags.service.js';
import { addDateDays, dateWindow, storeDate } from '../intelligence/intelligence.dates.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';

export const BUSINESS_PERFORMANCE_CONTRACT_VERSION = 1;

export interface BusinessPerformanceRange {
  from?: string;
  to?: string;
  days: number;
}

/** null means Unknown: a missing refund amount is never read as zero. */
export function refundedTotal(
  totals: Array<number | null>,
  financialStatus: string | null,
): number | null {
  if (totals.some((t) => t === null)) return null;
  if (totals.length === 0) return /REFUNDED/i.test(financialStatus ?? '') ? null : 0;
  return totals.reduce<number>((sum, t) => sum + (t ?? 0), 0);
}

function sumBuckets(buckets: TimelineBucket[]): TimelineBucket {
  const total: TimelineBucket = {
    date: 'total',
    byState: {},
    expectedAmount: 0,
    expectedUnknownAmountOrders: 0,
  };
  for (const bucket of buckets) {
    total.expectedAmount += bucket.expectedAmount;
    total.expectedUnknownAmountOrders += bucket.expectedUnknownAmountOrders;
    for (const [state, cell] of Object.entries(bucket.byState) as Array<
      [RevenueState, NonNullable<TimelineBucket['byState'][RevenueState]>]
    >) {
      const into = (total.byState[state] ??= { orders: 0, amount: 0, unknownAmountOrders: 0 });
      into.orders += cell.orders;
      into.amount += cell.amount;
      into.unknownAmountOrders += cell.unknownAmountOrders;
    }
  }
  return total;
}

export class BusinessPerformanceService {
  constructor(
    private readonly repository: BusinessPerformanceRepository,
    private readonly flags: Pick<typeof featureFlagService, 'isEnabled'> = featureFlagService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Shopify-only summary and revenue timelines from canonical order facts. */
  async read(storeId: string, range: BusinessPerformanceRange) {
    if (!(await this.flags.isEnabled(storeId, 'canonical-finance-read'))) {
      throw new AppError('Business performance is not enabled for this store', 404, 'NOT_ENABLED');
    }
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');

    const timezone = store.ianaTimezone;
    const today = storeDate(this.now(), timezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, timezone);
    const orders = await this.repository.orders(storeId, window.instantFrom, window.instantTo);

    const inStoreCurrency: Array<{ facts: OrderFacts; amount: number | null }> = [];
    const allFacts: OrderFacts[] = [];
    let otherCurrencyOrders = 0;
    for (const order of orders) {
      const facts = deriveOrderFacts({
        shopifyOrderId: order.shopifyOrderId,
        shopifyCreatedAt: order.shopifyCreatedAt,
        cancelledAt: order.cancelledAt,
        isTest: order.isTest,
        isB2B: order.isB2B,
        displayFinancialStatus: order.displayFinancialStatus,
        displayFulfillmentStatus: order.displayFulfillmentStatus,
        currencyCode: order.currencyCode,
        total: order.total,
        refundedTotal: refundedTotal(order.refundTotals, order.displayFinancialStatus),
        timezone,
      });
      allFacts.push(facts);
      // Unlike currencies are never added together; they are counted and left out of amounts.
      if (order.currencyCode && order.currencyCode !== store.currencyCode) {
        otherCurrencyOrders += 1;
        continue;
      }
      inStoreCurrency.push({ facts, amount: order.total });
    }

    const { eventSeries, cohortSeries } = buildRevenueTimelines(inStoreCurrency, (instant) =>
      storeDate(instant, timezone),
    );
    // Cohort buckets hold every order exactly once, so they give the full-range totals.
    const totals = sumBuckets(cohortSeries);

    return {
      contractVersion: BUSINESS_PERFORMANCE_CONTRACT_VERSION,
      range: { from, to, timezone },
      currency: store.currencyCode,
      orders: {
        total: allFacts.length,
        demandEligible: allFacts.filter((f) => f.demandEligible === true).length,
        demandUnknown: allFacts.filter((f) => f.demandEligible === null).length,
        excludedTest: allFacts.filter((f) => f.existence === 'TEST').length,
        otherCurrency: otherCurrencyOrders,
      },
      revenue: {
        byState: totals.byState,
        expected: {
          amount: totals.expectedAmount,
          unknownAmountOrders: totals.expectedUnknownAmountOrders,
        },
      },
      series: { event: eventSeries, cohort: cohortSeries },
    };
  }
}

export const businessPerformanceService = new BusinessPerformanceService(
  new BusinessPerformanceRepository(),
);
