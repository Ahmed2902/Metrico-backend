/**
 * Backend fixture catalogue for the locked purchase-optimization rules (AHM-113).
 * Batches: FXT-COM-001, FXT-REV-001, FXT-TZ-001, FXT-REV-002. Synthetic data only, no PII.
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

/**
 * AHM-62 verification. The revenue state depends only on courier connection and verified shipment
 * evidence, never on the store's country, currency or timezone (SYS-09, REV-02).
 */
const stores = [
  { label: 'Egypt', currencyCode: 'EGP', timezone: 'Africa/Cairo' },
  { label: 'United States', currencyCode: 'USD', timezone: 'America/New_York' },
  { label: 'Germany', currencyCode: 'EUR', timezone: 'Europe/Berlin' },
  { label: 'Japan', currencyCode: 'JPY', timezone: 'Asia/Tokyo' },
];

export const FXT_REV_002: OrderFactsFixture[] = [
  ...stores.flatMap((store) => [
    {
      fixtureId: `FXT-REV-002/no-courier-assumed-${store.label}`,
      decisionIds: ['REV-02', 'SYS-09'],
      sourceLabel: `synthetic ${store.label} store, no courier connected`,
      input: { ...baseOrder, currencyCode: store.currencyCode, timezone: store.timezone },
      expected: { demandEligible: true, revenueState: 'ASSUMED' },
    },
    {
      fixtureId: `FXT-REV-002/courier-connected-unmatched-${store.label}`,
      decisionIds: ['REV-02', 'SYS-09'],
      sourceLabel: `synthetic ${store.label} store, courier connected, no shipment match`,
      input: { ...baseOrder, currencyCode: store.currencyCode, timezone: store.timezone, courier: { connected: true } },
      expected: { demandEligible: true, revenueState: 'PENDING_UNVERIFIED' },
    },
  ]),
  {
    fixtureId: 'FXT-REV-002/cod-unpaid-assumed-immediately',
    decisionIds: ['REV-02'],
    sourceLabel: 'synthetic unpaid COD order, no courier connected',
    input: { ...baseOrder, displayFinancialStatus: 'PENDING' },
    expected: { demandEligible: true, revenueState: 'ASSUMED' },
  },
  {
    fixtureId: 'FXT-REV-002/test-order-no-assumed-revenue',
    decisionIds: ['REV-02', 'REV-03'],
    sourceLabel: 'synthetic test order, no courier connected',
    input: { ...baseOrder, isTest: true },
    expected: { demandEligible: false, revenueState: 'EXCLUDED' },
  },
  {
    fixtureId: 'FXT-REV-002/assumed-then-courier-connected',
    decisionIds: ['REV-02'],
    sourceLabel: 'synthetic order assumed before a courier connected and history imported',
    input: { ...baseOrder, courier: { connected: true, assumedBeforeConnection: true } },
    expected: { demandEligible: true, revenueState: 'ASSUMED' },
  },
  {
    fixtureId: 'FXT-REV-002/matched-delivery',
    decisionIds: ['REV-02', 'REV-17'],
    sourceLabel: 'synthetic order with a verified matched courier delivery',
    input: { ...baseOrder, courier: { connected: true, assumedBeforeConnection: true, verifiedOutcome: 'DELIVERED' } },
    expected: { demandEligible: true, revenueState: 'DELIVERED' },
  },
  {
    fixtureId: 'FXT-REV-002/matched-return',
    decisionIds: ['REV-02', 'REV-18'],
    sourceLabel: 'synthetic order with a verified matched courier return',
    input: { ...baseOrder, courier: { connected: true, verifiedOutcome: 'RETURNED' } },
    expected: { demandEligible: true, revenueState: 'EXCLUDED' },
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
