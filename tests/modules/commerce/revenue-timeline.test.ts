import { describe, expect, it } from 'vitest';
import {
  deriveOrderFacts,
  type OrderFactsInput,
} from '../../../src/modules/commerce/order-facts.js';
import { buildRevenueTimelines } from '../../../src/modules/commerce/revenue-timeline.js';
import { storeDate } from '../../../src/lib/store-dates.js';

const tz = 'Africa/Cairo';
const mk = (
  id: string,
  createdAt: string,
  extra: Partial<OrderFactsInput> = {},
  amount: number | null = 100,
) => ({
  facts: deriveOrderFacts({
    shopifyOrderId: id,
    shopifyCreatedAt: new Date(createdAt),
    cancelledAt: null,
    isTest: false,
    isB2B: false,
    displayFinancialStatus: 'PENDING',
    displayFulfillmentStatus: null,
    currencyCode: 'EGP',
    total: amount,
    refundedTotal: 0,
    timezone: tz,
    ...extra,
  }),
  amount,
});
const dateOf = (d: Date) => storeDate(d, tz);

describe('revenue timelines (FXT-REV-001, Shopify-only)', () => {
  it('books Assumed revenue immediately at order creation in store-local days', () => {
    const { eventSeries, cohortSeries } = buildRevenueTimelines(
      [mk('1', '2026-12-01T22:30:00Z'), mk('2', '2026-12-01T10:00:00Z')],
      dateOf,
    );
    expect(eventSeries.map((b) => [b.date, b.expectedAmount])).toEqual([
      ['2026-12-01', 100],
      ['2026-12-02', 100],
    ]);
    expect(cohortSeries.map((b) => b.date)).toEqual(['2026-12-01', '2026-12-02']);
  });

  it('excludes test and cancelled orders from expected revenue but keeps them visible by state', () => {
    const { eventSeries } = buildRevenueTimelines(
      [
        mk('1', '2026-12-01T10:00:00Z'),
        mk('2', '2026-12-01T11:00:00Z', { isTest: true }),
        mk('3', '2026-12-01T12:00:00Z', { cancelledAt: new Date('2026-12-01T13:00:00Z') }),
      ],
      dateOf,
    );
    expect(eventSeries).toHaveLength(1);
    expect(eventSeries[0]!.expectedAmount).toBe(100);
  });

  it('keeps missing amounts Unknown instead of summing zero', () => {
    const { cohortSeries } = buildRevenueTimelines(
      [mk('1', '2026-12-01T10:00:00Z', {}, null)],
      dateOf,
    );
    expect(cohortSeries[0]!.expectedAmount).toBe(0);
    expect(cohortSeries[0]!.expectedUnknownAmountOrders).toBe(1);
    expect(cohortSeries[0]!.byState.ASSUMED?.unknownAmountOrders).toBe(1);
  });

  it('is idempotent on replayed orders', () => {
    const order = mk('1', '2026-12-01T10:00:00Z');
    const { cohortSeries } = buildRevenueTimelines([order, order], dateOf);
    expect(cohortSeries[0]!.byState.ASSUMED?.orders).toBe(1);
  });

  it('later courier delivery moves the event date but never the original cohort', () => {
    const delivered = mk('1', '2026-12-01T10:00:00Z', {
      courier: { connected: true, assumedBeforeConnection: true, verifiedOutcome: 'DELIVERED' },
    });
    const { eventSeries, cohortSeries } = buildRevenueTimelines(
      [{ ...delivered, eventAt: new Date('2026-12-04T10:00:00Z') }],
      dateOf,
    );
    expect(eventSeries[0]!.date).toBe('2026-12-04');
    expect(cohortSeries[0]!.date).toBe('2026-12-01');
    expect(cohortSeries[0]!.byState.DELIVERED?.orders).toBe(1);
  });
});

describe('reversed revenue keeps its original recognition (REV-05)', () => {
  it('shows Delivered on the recognised date and Excluded on the reversal date; the cohort never moves', () => {
    const facts = deriveOrderFacts({
      shopifyOrderId: 'o1',
      shopifyCreatedAt: new Date('2026-12-01T10:00:00Z'),
      cancelledAt: null,
      isTest: false,
      isB2B: false,
      displayFinancialStatus: 'PAID',
      displayFulfillmentStatus: null,
      currencyCode: 'EGP',
      total: 500,
      refundedTotal: 0,
      timezone: 'Africa/Cairo',
      courier: { connected: true, verifiedOutcome: 'RETURNED' },
    });
    const { eventSeries, cohortSeries } = buildRevenueTimelines(
      [{ facts, amount: 500, eventAt: new Date('2026-12-07T10:00:00Z'), recognisedAt: new Date('2026-12-03T10:00:00Z') }],
      (instant) => instant.toISOString().slice(0, 10),
    );
    expect(eventSeries.map((b) => [b.date, Object.keys(b.byState)])).toEqual([
      ['2026-12-03', ['DELIVERED']],
      ['2026-12-07', ['EXCLUDED']],
    ]);
    expect(cohortSeries.map((b) => [b.date, Object.keys(b.byState)])).toEqual([['2026-12-01', ['EXCLUDED']]]);
  });
});
