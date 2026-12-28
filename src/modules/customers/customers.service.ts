import { z } from 'zod';

import { env } from '../../config/env.js';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, comparisonRange, storeDate } from '../../lib/store-dates.js';
import { COMPARISON_NOT_COVERED, orderValues, moneyService, type MoneyService } from '../business-performance/index.js';
import { analyticsRangeQuerySchema, compareWithSchema, orderValueOf, readOrderSalesOfDays } from '../analytics-core/index.js';
import { buildSegments } from './customer-segments.js';
import { identityCause } from './identity-cause.js';
import { CustomersRepository } from './customers.repository.js';
import { buildRetention, CAMPAIGN_RETENTION_CONFIG } from './campaign-retention.js';
import { buildDiscountSummary, type DiscountOrderFact } from './discount-buyers.js';
import { customerSummary, type MoneyInput } from './customer-summary.js';
import { addMonths, buildBreakdown, buildCohorts, channelOf, periodMetrics, productOf, type CustomerOrderFact } from './customer-aggregates.js';

export const CUSTOMERS_CONTRACT_VERSION = 1;
export const COHORT_MONTHS = 12;
const BREAKDOWN_LIMIT = 10;
/** Below this share of orders with a customer, the numbers are shown but flagged as partial. */
const KEYED_SHARE_WARN = 0.95;

export const customersQuerySchema = analyticsRangeQuerySchema.and(compareWithSchema).and(z.object({ compare: z.enum(['true', 'false']).default('true').transform((v) => v === 'true') }));
export type CustomersQuery = z.infer<typeof customersQuerySchema>;

type Quality = { code: string; severity: 'INFO' | 'WARNING'; message: string; count?: number };

/**
 * Customer aggregates for a store (AHM-187). Customers are store-scoped hashes and never leave this service: no
 * response carries a key, a name, an email or a phone. Computed live from orders, so a customer removed by a Shopify
 * redaction (their orders are deleted) is gone on the next read.
 */
export class CustomersService {
  constructor(
    private readonly repository = new CustomersRepository(),
    private readonly money: Pick<MoneyService, 'salesPlaced'> & Partial<Pick<MoneyService, 'read' | 'comparisonPeriod'>> = moneyService,
    private readonly now: () => Date = () => new Date(),
    private readonly orderSales: typeof readOrderSalesOfDays = readOrderSalesOfDays,
  ) {}

  /**
   * Repeat behaviour of the customers each paid campaign won, beside the store's own (AHM-261). Aggregates only: no customer key,
   * name or order leaves this method. NOT_CAPTURED when no order carries a customer (customer sync is off).
   */
  async campaignRetention(storeId: string) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = addDateDays(today, -(CAMPAIGN_RETENTION_CONFIG.windowDays - 1));
    const level = await this.money.salesPlaced(storeId, from, today, store.currencyCode);
    const attributes = await this.repository.rows(storeId, level.rows.map((r) => r.orderId));
    const facts: CustomerOrderFact[] = level.rows.map((r) => {
      const a = attributes.get(r.orderId);
      const values = orderValues(r.money);
      return { orderId: r.orderId, customerKey: a?.customerKey ?? null, date: r.date, customerOrderIndex: a?.customerOrderIndex ?? null, netRevenue: values.netRevenue, contribution: values.contribution, channel: a?.channel ?? null, firstProduct: a?.firstProduct ?? null, firstProductUnknown: a?.firstProductUnknown ?? false, campaign: a?.campaign ?? null };
    });
    return { ...buildRetention(facts, today), currency: store.currencyCode, truncated: level.truncated };
  }

  /** Discounts and whether discount buyers come back (AHM-309). Aggregates only: no customer key, name or order leaves this method. */
  async discounts(storeId: string, query: CustomersQuery) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const to = query.to ?? today;
    const from = query.from ?? addDateDays(today, -(query.days - 1));
    if (from > to) throw new AppError('from must not be after to', 400, 'CUSTOMERS_BAD_RANGE');
    // Orders after the range are read too: a first-time buyer "came back" by ordering later.
    const level = await this.money.salesPlaced(storeId, from, today > to ? today : to, store.currencyCode);
    const ids = level.rows.map((r) => r.orderId);
    const [attributes, codes] = await Promise.all([this.repository.rows(storeId, ids), this.repository.discountCodes(storeId, ids)]);
    const facts: DiscountOrderFact[] = level.rows.map((r) => {
      const a = attributes.get(r.orderId);
      const values = orderValues(r.money);
      const discount = r.money.discounts.known === r.money.discounts.total ? r.money.discounts.amount : null;
      return { orderId: r.orderId, customerKey: a?.customerKey ?? null, customerOrderIndex: a?.customerOrderIndex ?? null, date: r.date, netRevenue: values.netRevenue, contribution: values.contribution, discount, discountCodes: codes.get(r.orderId) ?? [] };
    });
    return { ...buildDiscountSummary(facts, { from, to }), currency: store.currencyCode, truncated: level.truncated, courierConnected: level.shipping.courierConnected };
  }

  /** Ad spend and net profit for the same dates from the Money statement; null (Unknown) when it cannot be read. */
  private async moneyFigures(storeId: string, from: string, to: string): Promise<MoneyInput | null> {
    if (!this.money.read) return null;
    try {
      const statement = await this.money.read(storeId, { from, to, days: 30, groupBy: 'month', compare: false });
      return { adSpend: statement.total.adSpend.amount, netProfit: statement.total.netProfit.amount };
    } catch {
      return null;
    }
  }

  async read(storeId: string, query: CustomersQuery) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const to = query.to ?? today;
    const from = query.from ?? addDateDays(today, -(query.days - 1));
    if (from > to) throw new AppError('from must not be after to', 400, 'CUSTOMERS_BAD_RANGE');
    const compared = !query.compare ? null : this.money.comparisonPeriod ? await this.money.comparisonPeriod(storeId, from, to, store.ianaTimezone, query.compareWith) : comparisonRange(from, to);

    // One read covers the period, the comparison period and the cohort months.
    const firstCohort = addMonths(to.slice(0, 7), -COHORT_MONTHS);
    const windowStart = [`${firstCohort}-01`, compared?.from ?? from].sort()[0]!;
    const level = await this.money.salesPlaced(storeId, windowStart, to, store.currencyCode);
    const attributes = await this.repository.rows(storeId, level.rows.map((r) => r.orderId));

    const facts: CustomerOrderFact[] = level.rows.map((r) => {
      const a = attributes.get(r.orderId);
      const values = orderValues(r.money);
      return { orderId: r.orderId, customerKey: a?.customerKey ?? null, date: r.date, customerOrderIndex: a?.customerOrderIndex ?? null, netRevenue: values.netRevenue, contribution: values.contribution, channel: a?.channel ?? null, firstProduct: a?.firstProduct ?? null, firstProductUnknown: a?.firstProductUnknown ?? false, campaign: a?.campaign ?? null };
    });

    const keyed = facts.filter((f) => f.customerKey !== null).length;
    const keyedShare = facts.length > 0 ? keyed / facts.length : null;
    const quality: Quality[] = [];
    if (facts.length > 0 && keyed === 0)
      quality.push({ code: 'CUSTOMER_ID_NOT_CAPTURED', severity: 'WARNING', message: 'Customer identity is not being collected yet, so repeat rate, cohorts and lifetime value are unavailable. New and returning orders still work.' });
    else if (keyedShare !== null && keyedShare < KEYED_SHARE_WARN)
      quality.push({ code: 'CUSTOMER_ID_PARTIAL', severity: 'WARNING', message: 'Some orders have no customer: guest checkouts, or orders synced before customer identity was switched on. They are left out of customer metrics.', count: facts.length - keyed });
    if (query.compare && !compared) quality.push(COMPARISON_NOT_COVERED);
    if (level.truncated) quality.push({ code: 'ORDERS_TRUNCATED', severity: 'WARNING', message: 'The window has more orders than one read covers. Pick a shorter period; cohorts may be incomplete.' });

    const cohortResult = buildCohorts(facts, { today, maxMonths: COHORT_MONTHS, firstCohort });
    if (cohortResult.unverifiedFirstOrder > 0)
      quality.push({ code: 'COHORT_FIRST_ORDER_UNVERIFIED', severity: 'INFO', message: 'Customers whose first order is older than the synced history, or has no order count from Shopify, are left out of cohorts.', count: cohortResult.unverifiedFirstOrder });
    if (level.leftOut && level.leftOut.pending > 0) quality.push({ code: 'PENDING_DELIVERY', severity: 'INFO', message: 'These orders are not delivered yet, so they are left out until they arrive.', count: level.leftOut.pending });
    if (level.leftOut && level.leftOut.notDelivered > 0) quality.push({ code: 'ORDERS_NOT_DELIVERED', severity: 'INFO', message: 'These orders were refused or returned, so they are not counted as purchases.', count: level.leftOut.notDelivered });
    if (level.counts.cancelled > 0) quality.push({ code: 'ORDERS_CANCELLED_EXCLUDED', severity: 'INFO', message: 'Cancelled orders are left out.', count: level.counts.cancelled });
    if (level.counts.otherCurrency > 0) quality.push({ code: 'ORDERS_OTHER_CURRENCY', severity: 'WARNING', message: 'Orders in another currency are not converted and are left out.', count: level.counts.otherCurrency });

    // A merchant who sees "not captured" needs the cause and the next step, not just the warning.
    const lastImport = keyed < facts.length ? await this.repository.lastOrderImport(storeId).catch(() => null) : null;
    const why = keyed < facts.length ? identityCause({ customerSyncEnabled: env.SHOPIFY_ORDER_CUSTOMER_SYNC, lastImportMode: lastImport?.mode ?? null, lastImportWasDenied: lastImport?.deniedRecently ?? false }) : null;
    const courierConnected = level.shipping.courierConnected;
    // Average order value as on Home: every order placed, before returns, without VAT and shipping.
    const sold = await this.orderSales(storeId, store, { from, to }, compared);
    const orderValue = (of: 'CURRENT' | 'COMPARISON') => ({ aov: { new: orderValueOf(sold, of, 'NEW'), returning: orderValueOf(sold, of, 'RETURNING') } });
    const period = { ...periodMetrics(facts, { from, to }), ...orderValue('CURRENT') };
    const previous = compared ? { ...periodMetrics(facts, compared), ...orderValue('COMPARISON') } : null;
    const [currentMoney, previousMoney] = await Promise.all([this.moneyFigures(storeId, from, to), compared ? this.moneyFigures(storeId, compared.from, compared.to) : Promise.resolve(null)]);
    return {
      contractVersion: CUSTOMERS_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone },
      currency: store.currencyCode,
      identity: {
        state: keyed === 0 ? ('NOT_CAPTURED' as const) : keyedShare !== null && keyedShare < KEYED_SHARE_WARN ? ('PARTIAL' as const) : ('CAPTURED' as const),
        orders: facts.length,
        ordersWithCustomer: keyed,
        guestOrders: facts.length - keyed,
        customersSeen: cohortResult.keyedCustomers,
        why,
      },
      basis: {
        newOrReturning: "From Shopify's own order count for the customer on each order. An order with no count is Unknown, never guessed.",
        revenue: 'Net revenue after discounts and refunds, ex-tax, the same as the Money screen. Unknown where an input is missing.',
        averageOrderValue: 'Products after discounts over the orders placed, before returns, without VAT and shipping: the same as on Home.',
        contribution: 'Net revenue plus shipping charged, less product cost, shipping cost, payment fees and other costs. Before ads and return loss, which are not tied to one customer.',
        revenueTiming: level.leftOut ? ('DELIVERED_BY_ORDER_DATE' as const) : ('ASSUMED_AT_ORDER_CREATION' as const),
      },
      courier: {
        connected: courierConnected,
        mode: level.leftOut ? ('COURIER_CONFIRMED' as const) : courierConnected ? ('COURIER_CONNECTED_OUTCOMES_PENDING' as const) : ('NO_COURIER' as const),
        note: level.leftOut ? 'Only delivered orders count, on the day they were placed. Refused, returned and undelivered orders are left out.' : courierConnected ? 'Courier-confirmed revenue does not feed customer values yet. Refused cash-on-delivery orders still count as purchases.' : 'Revenue is assumed at order creation. Connect a courier to count only delivered orders.',
      },
      period,
      previous,
      summary: customerSummary({ facts, current: period, previous, currentMoney, previousMoney }),
      segments: keyed > 0 ? buildSegments(facts, today) : null,
      cohorts: { maxMonths: COHORT_MONTHS, firstCohort, items: cohortResult.cohorts, customersLeftOut: cohortResult.unverifiedFirstOrder },
      breakdowns: {
        channel: buildBreakdown(facts, channelOf, { firstCohort, limit: BREAKDOWN_LIMIT }),
        firstProduct: buildBreakdown(facts, productOf, { firstCohort, limit: BREAKDOWN_LIMIT }),
      },
      dataQuality: quality,
    };
  }
}

export const customersService = new CustomersService();
