/**
 * Backend fixture catalogue for the locked purchase-optimization rules (AHM-113).
 * First batch: FXT-COM-001, FXT-REV-001, FXT-TZ-001. Synthetic data only, no PII.
 * Each fixture has a stable fixtureId, exact decisionIds (no ranges) and a no-PII source label.
 */
import type { OrderFactsInput } from '../../src/modules/commerce/order-facts.js';

export interface OrderFactsFixture {
  fixtureId: string;
  decisionIds: string[];
  sourceLabel: string;
  input: OrderFactsInput;
  expected: {
    demandEligible: boolean | null;
    revenueState: string;
    reasons?: string[];
  };
}

export const baseOrder: OrderFactsInput = {
  shopifyOrderId: 'gid://shopify/Order/1',
  shopifyCreatedAt: new Date('2026-12-01T22:30:00.000Z'),
  cancelledAt: null,
  isTest: false,
  isB2B: false,
  displayFinancialStatus: 'PAID',
  displayFulfillmentStatus: 'UNFULFILLED',
  currencyCode: 'EGP',
  total: 1000,
  refundedTotal: 0,
  timezone: 'Africa/Cairo',
};

export const FXT_COM_001: OrderFactsFixture[] = [
  {
    fixtureId: 'FXT-COM-001/genuine-paid',
    decisionIds: ['COM-02', 'COM-03'],
    sourceLabel: 'synthetic genuine paid order',
    input: baseOrder,
    expected: { demandEligible: true, revenueState: 'ASSUMED' },
  },
  {
    fixtureId: 'FXT-COM-001/cod-unpaid',
    decisionIds: ['COM-09', 'INV-11'],
    sourceLabel: 'synthetic cash-on-delivery order, payment pending',
    input: { ...baseOrder, displayFinancialStatus: 'PENDING' },
    expected: { demandEligible: true, revenueState: 'ASSUMED' },
  },
  {
    fixtureId: 'FXT-COM-001/test-order',
    decisionIds: ['COM-02'],
    sourceLabel: 'synthetic Shopify test order',
    input: { ...baseOrder, isTest: true },
    expected: { demandEligible: false, revenueState: 'EXCLUDED' },
  },
  {
    fixtureId: 'FXT-COM-001/unknown-classification',
    decisionIds: ['COM-12'],
    sourceLabel: 'synthetic order with missing test and payment fields',
    input: { ...baseOrder, isTest: null, displayFinancialStatus: null },
    expected: { demandEligible: null, revenueState: 'UNKNOWN' },
  },
  {
    fixtureId: 'FXT-COM-001/cancelled-delivered-conflict',
    decisionIds: ['COM-10'],
    sourceLabel: 'synthetic cancelled order with courier delivery',
    input: {
      ...baseOrder,
      cancelledAt: new Date('2026-12-02T08:00:00.000Z'),
      courier: { connected: true, verifiedOutcome: 'DELIVERED' },
    },
    expected: {
      demandEligible: true,
      revenueState: 'EXCLUDED',
      reasons: ['CANCELLATION_DELIVERY_CONFLICT'],
    },
  },
];

export const FXT_REV_001: OrderFactsFixture[] = [
  {
    fixtureId: 'FXT-REV-001/no-courier-assumed',
    decisionIds: ['REV-02'],
    sourceLabel: 'synthetic order, no courier connected',
    input: baseOrder,
    expected: { demandEligible: true, revenueState: 'ASSUMED' },
  },
  {
    fixtureId: 'FXT-REV-001/courier-connected-unmatched',
    decisionIds: ['REV-02'],
    sourceLabel: 'synthetic order, courier connected, no shipment match',
    input: { ...baseOrder, courier: { connected: true } },
    expected: { demandEligible: true, revenueState: 'PENDING_UNVERIFIED' },
  },
  {
    fixtureId: 'FXT-REV-001/assumed-before-courier',
    decisionIds: ['REV-02'],
    sourceLabel: 'synthetic order assumed before a courier was connected',
    input: { ...baseOrder, courier: { connected: true, assumedBeforeConnection: true } },
    expected: { demandEligible: true, revenueState: 'ASSUMED' },
  },
  {
    fixtureId: 'FXT-REV-001/fulfilled-not-delivered',
    decisionIds: ['REV-03'],
    sourceLabel: 'synthetic Shopify-fulfilled order without courier proof',
    input: { ...baseOrder, displayFulfillmentStatus: 'FULFILLED' },
    expected: { demandEligible: true, revenueState: 'ASSUMED' },
  },
];

export interface TimezoneFixture {
  fixtureId: string;
  decisionIds: string[];
  sourceLabel: string;
  timeZone: string;
  localDate: string;
  expectedSyncInstant: string;
  expectedResolution: 'exact' | 'gap-shifted' | 'repeated-first';
}

export const FXT_TZ_001: TimezoneFixture[] = [
  {
    fixtureId: 'FXT-TZ-001/cairo-winter',
    decisionIds: ['TZ-02'],
    sourceLabel: 'synthetic Cairo store, standard time',
    timeZone: 'Africa/Cairo',
    localDate: '2026-01-15',
    expectedSyncInstant: '2026-01-15T01:00:00.000Z',
    expectedResolution: 'exact',
  },
  {
    fixtureId: 'FXT-TZ-001/new-york-spring-forward-day',
    decisionIds: ['TZ-05'],
    sourceLabel: 'synthetic New York store, spring-forward day',
    timeZone: 'America/New_York',
    localDate: '2026-03-08',
    expectedSyncInstant: '2026-03-08T07:00:00.000Z',
    expectedResolution: 'exact',
  },
];
