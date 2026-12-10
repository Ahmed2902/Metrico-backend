import { AppError } from '../../errors/app-error.js';
import { deriveOrderFacts, type OrderFacts, type RevenueState } from '../commerce/index.js';
import { buildRevenueTimelines, type TimelineBucket, type TimelineOrder } from '../commerce/index.js';
import { deriveCourierRevenueEvidence } from '../shipments/index.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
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

/** How each revenue state is labelled for people. Delivered is only ever reached through courier evidence. */
export const REVENUE_STATE_LABELS: Record<RevenueState, string> = {
  ASSUMED: 'Assumed',
  PENDING_UNVERIFIED: 'Pending',
  DELIVERED: 'Courier-confirmed',
  EXCLUDED: 'Excluded',
  UNKNOWN: 'Unknown',
};

const MAX_RECONCILED_LISTED = 100;

export class BusinessPerformanceService {
  constructor(
    private readonly repository: BusinessPerformanceRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Shopify-only summary and revenue timelines from canonical order facts. */
  async read(storeId: string, range: BusinessPerformanceRange) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');

    const timezone = store.ianaTimezone;
    const today = storeDate(this.now(), timezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, timezone);
    const [orders, connection] = await Promise.all([
      this.repository.orders(storeId, window.instantFrom, window.instantTo),
      this.repository.courierConnection(storeId),
    ]);
    const switchedAt = connection?.createdAt ?? null;

    const courier = {
      confirmedDelivered: 0,
      reversed: 0,
      pendingWithCourier: 0,
      assumedBeforeConnection: 0,
      confirmedWithoutDate: 0,
    };
    const reconciliation = {
      courierReversedAmount: 0,
      courierReversedUnknownAmountOrders: 0,
      alsoRefundedInShopify: 0,
      deliveredButFullyRefunded: 0,
      orders: [] as Array<{
        shopifyOrderId: string;
        courierOutcome: string;
        shopifyRefund: string;
        reversedAmount: number | null;
        reversalDate: string | null;
      }>,
    };

    const inStoreCurrency: TimelineOrder[] = [];
    const allFacts: OrderFacts[] = [];
    let otherCurrencyOrders = 0;
    for (const order of orders) {
      const evidence = deriveCourierRevenueEvidence(order.shipments);
      const beforeConnection = switchedAt !== null && order.shopifyCreatedAt < switchedAt;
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
        courier: {
          connected: connection !== null,
          verifiedOutcome: evidence.verifiedOutcome,
          // Before the switch the order was Assumed and stays so until the courier says what happened (REV-02, SHP-18).
          assumedBeforeConnection: beforeConnection && evidence.verifiedOutcome === null,
        },
      });
      allFacts.push(facts);
      const sameCurrency = !order.currencyCode || order.currencyCode === store.currencyCode;
      if (connection) {
        if (evidence.verifiedOutcome === 'DELIVERED') {
          courier.confirmedDelivered += 1;
          if (!evidence.eventAt) courier.confirmedWithoutDate += 1;
        } else if (evidence.verifiedOutcome) courier.reversed += 1;
        else if (beforeConnection) courier.assumedBeforeConnection += 1;
        else courier.pendingWithCourier += 1;
      }
      if (evidence.verifiedOutcome && evidence.verifiedOutcome !== 'DELIVERED' && sameCurrency) {
        // The courier reverses the whole order once. A Shopify refund on the same order is kept as evidence and
        // never subtracted a second time (AHM-13).
        if (order.total === null) reconciliation.courierReversedUnknownAmountOrders += 1;
        else reconciliation.courierReversedAmount += order.total;
        if (facts.refund === 'PARTIAL' || facts.refund === 'FULL') reconciliation.alsoRefundedInShopify += 1;
        if (reconciliation.orders.length < MAX_RECONCILED_LISTED && facts.refund !== 'NONE')
          reconciliation.orders.push({
            shopifyOrderId: order.shopifyOrderId,
            courierOutcome: evidence.verifiedOutcome,
            shopifyRefund: facts.refund,
            reversedAmount: order.total,
            reversalDate: evidence.eventAt ? storeDate(evidence.eventAt, timezone) : null,
          });
      }
      if (evidence.verifiedOutcome === 'DELIVERED' && facts.refund === 'FULL') reconciliation.deliveredButFullyRefunded += 1;
      // Unlike currencies are never added together; they are counted and left out of amounts.
      if (order.currencyCode && order.currencyCode !== store.currencyCode) {
        otherCurrencyOrders += 1;
        continue;
      }
      inStoreCurrency.push({
        facts,
        amount: order.total,
        eventAt: evidence.verifiedOutcome ? evidence.eventAt : undefined,
        recognisedAt: evidence.verifiedOutcome ? evidence.recognisedAt : undefined,
      });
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
      courier: {
        mode: connection ? 'bosta' : 'none',
        /** The date revenue switched from Assumed to courier-confirmed; earlier orders stay Assumed until the courier reports. */
        switchDate: switchedAt ? storeDate(switchedAt, timezone) : null,
        ...(connection ? courier : {}),
      },
      stateLabels: REVENUE_STATE_LABELS,
      reconciliation: connection
        ? reconciliation
        : null,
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
