/**
 * FXT-SHP-001 (matching and structure) and FXT-SHP-002 (status and revenue state) for the
 * courier rules SHP-02..SHP-18 (AHM-113, AHM-167). Synthetic data only, no PII: orders and
 * shipments carry opaque references only (never names, phones or addresses).
 *
 * Each case exists with no courier connected and with Bosta connected. Where the order-facts
 * engine already decides the case, `engineInput`/`engineExpected` are checked against
 * `deriveOrderFacts`; the other expected facts belong to the shipment engines (AHM-208 matching, AHM-209 lifecycle).
 */
import type { OrderFactsInput } from '../../src/modules/commerce/order-facts.js';
import { inBothModes, type CatalogueEntry, type ModeCase } from './catalogue.js';

const consumedBy = ['tests/modules/fixtures/fixture-catalogue.test.ts'];

const order: OrderFactsInput = {
  shopifyOrderId: 'gid://shopify/Order/9',
  shopifyCreatedAt: new Date('2026-12-01T10:00:00.000Z'),
  cancelledAt: null,
  isTest: false,
  isB2B: false,
  displayFinancialStatus: 'PENDING',
  displayFulfillmentStatus: 'UNFULFILLED',
  currencyCode: 'EGP',
  total: 1000,
  refundedTotal: 0,
  timezone: 'Africa/Cairo',
};

interface ShipmentCase extends ModeCase {
  engine?: {
    bosta: NonNullable<OrderFactsInput['courier']>;
    revenueState: string;
    reasons?: string[];
  };
}

/** With no courier connected there are no shipments: the order stays Assumed (REV-02). */
const noCourier = {
  facts: { shipments: [], courier: { connected: false } },
  expected: { matchAttempted: false, unmatchedQueue: 0, revenueState: 'ASSUMED' },
};

const matching: ShipmentCase[] = [
  {
    caseKey: 'exact-unique-reference-auto-matches',
    decisionIds: ['SHP-02'],
    label: 'one shipment whose reference equals the Shopify order reference',
    facts: {
      shipments: [{ id: 'SH1', reference: '#9', status: 'DELIVERED' }],
      orderReference: '#9',
    },
    expected: {
      matched: ['SH1'],
      matchMethod: 'EXACT_REFERENCE',
      unmatchedQueue: 0,
      revenueState: 'DELIVERED',
    },
    byMode: { NO_COURIER: noCourier },
    engine: { bosta: { connected: true, verifiedOutcome: 'DELIVERED' }, revenueState: 'DELIVERED' },
  },
  {
    caseKey: 'phone-amount-name-never-match',
    decisionIds: ['SHP-03'],
    label: 'shipment with no reference but a matching amount and area',
    facts: { shipments: [{ id: 'SH2', reference: null, amount: 1000, area: 'Zone A' }] },
    expected: { matched: [], unmatchedQueue: 1, revenueState: 'PENDING_UNVERIFIED' },
    byMode: { NO_COURIER: noCourier },
    engine: { bosta: { connected: true }, revenueState: 'PENDING_UNVERIFIED' },
  },
  {
    caseKey: 'ambiguous-reference-stays-unmatched',
    decisionIds: ['SHP-04'],
    label: 'two shipments carrying the same order reference',
    facts: {
      shipments: [
        { id: 'SH3', reference: '#9' },
        { id: 'SH4', reference: '#9' },
      ],
      orderReference: '#9',
    },
    expected: {
      matched: [],
      unmatchedQueue: 2,
      reviewRequired: true,
      revenueState: 'PENDING_UNVERIFIED',
    },
    byMode: { NO_COURIER: noCourier },
    engine: { bosta: { connected: true }, revenueState: 'PENDING_UNVERIFIED' },
  },
  {
    caseKey: 'one-order-two-shipments-needs-all-delivered',
    decisionIds: ['SHP-06', 'SHP-07'],
    label: 'one order split into two shipments, only one delivered',
    facts: {
      shipments: [
        { id: 'SH5', status: 'DELIVERED', required: true },
        { id: 'SH6', status: 'IN_TRANSIT', required: true },
      ],
    },
    expected: {
      orderDelivered: false,
      deliveredShipments: ['SH5'],
      revenueState: 'PENDING_UNVERIFIED',
    },
    byMode: { NO_COURIER: noCourier },
    engine: { bosta: { connected: true }, revenueState: 'PENDING_UNVERIFIED' },
  },
  {
    caseKey: 'duplicate-shipment-events-count-once',
    decisionIds: ['SHP-09'],
    label: 'the same delivery event received twice',
    facts: {
      shipments: [{ id: 'SH7', status: 'DELIVERED' }],
      events: [
        { id: 'E1', type: 'DELIVERED' },
        { id: 'E1', type: 'DELIVERED' },
      ],
    },
    expected: { eventsCounted: 1, revenueRecognisedTimes: 1, revenueState: 'DELIVERED' },
    byMode: { NO_COURIER: noCourier },
    engine: { bosta: { connected: true, verifiedOutcome: 'DELIVERED' }, revenueState: 'DELIVERED' },
  },
];

const states: ShipmentCase[] = [
  {
    caseKey: 'unknown-provider-status-is-not-delivery',
    decisionIds: ['SHP-10'],
    label: 'shipment with a provider status Metrico does not recognise',
    facts: { shipments: [{ id: 'SH8', sourceStatus: 'OUT_FOR_SORTING_X', normalised: 'UNKNOWN' }] },
    expected: {
      normalisedStatus: 'UNKNOWN',
      sourceStatusPreserved: true,
      revenueState: 'PENDING_UNVERIFIED',
    },
    byMode: { NO_COURIER: noCourier },
    engine: { bosta: { connected: true }, revenueState: 'PENDING_UNVERIFIED' },
  },
  {
    caseKey: 'latest-status-wins-and-reversal-is-flagged',
    decisionIds: ['SHP-11', 'REV-05'],
    label: 'shipment delivered on 3 December then returned on 6 December',
    facts: {
      shipments: [
        {
          id: 'SH9',
          transitions: [
            { status: 'DELIVERED', at: '2026-12-03' },
            { status: 'RETURNED', at: '2026-12-06' },
          ],
        },
      ],
    },
    expected: {
      currentStatus: 'RETURNED',
      reversalFlagged: true,
      reversalDate: '2026-12-06',
      revenueState: 'EXCLUDED',
    },
    byMode: { NO_COURIER: noCourier },
    engine: {
      bosta: { connected: true, verifiedOutcome: 'RETURNED' },
      revenueState: 'EXCLUDED',
      reasons: ['COURIER_RETURNED'],
    },
  },
  {
    caseKey: 'return-to-sender-before-delivery-is-failed',
    decisionIds: ['SHP-12'],
    label: 'shipment returned to sender before reaching the customer',
    facts: { shipments: [{ id: 'SH10', status: 'RETURNED_TO_SENDER', deliveredBefore: false }] },
    expected: { classification: 'FAILED_RTS', customerReturn: false, revenueState: 'EXCLUDED' },
    byMode: { NO_COURIER: noCourier },
    engine: {
      bosta: { connected: true, verifiedOutcome: 'FAILED' },
      revenueState: 'EXCLUDED',
      reasons: ['COURIER_FAILED'],
    },
  },
  {
    caseKey: 'customer-return-reverses-on-return-event-date',
    decisionIds: ['SHP-13', 'REV-10'],
    label: 'delivered shipment returned by the customer, no Shopify refund recorded',
    facts: {
      shipments: [{ id: 'SH11', status: 'CUSTOMER_RETURNED', returnedAt: '2026-12-07' }],
      shopifyRefund: false,
    },
    expected: {
      classification: 'CUSTOMER_RETURN',
      reversalDate: '2026-12-07',
      revenueState: 'EXCLUDED',
    },
    byMode: { NO_COURIER: noCourier },
    engine: {
      bosta: { connected: true, verifiedOutcome: 'RETURNED' },
      revenueState: 'EXCLUDED',
      reasons: ['COURIER_RETURNED'],
    },
  },
  {
    caseKey: 'exchange-value-comes-only-from-shopify',
    decisionIds: ['SHP-14', 'REV-12'],
    label: 'courier exchange shipment with a Shopify replacement transaction',
    facts: {
      shipments: [{ id: 'SH12', type: 'EXCHANGE' }],
      shopifyReplacementTransaction: { amount: 200 },
    },
    expected: {
      operationallyLinked: true,
      replacementValue: 200,
      valueSource: 'SHOPIFY_TRANSACTION',
    },
    byMode: {
      NO_COURIER: {
        facts: { shipments: [] },
        expected: {
          operationallyLinked: false,
          replacementValue: 200,
          valueSource: 'SHOPIFY_TRANSACTION',
        },
      },
    },
  },
  {
    caseKey: 'outage-keeps-last-confirmed-status',
    decisionIds: ['SHP-16'],
    label: 'courier API unreachable after a confirmed in-transit status',
    facts: { shipments: [{ id: 'SH13', lastConfirmed: 'IN_TRANSIT' }], providerReachable: false },
    expected: {
      status: 'IN_TRANSIT',
      staleWarning: true,
      inferredStatus: null,
      revenueState: 'PENDING_UNVERIFIED',
    },
    byMode: { NO_COURIER: noCourier },
    engine: { bosta: { connected: true }, revenueState: 'PENDING_UNVERIFIED' },
  },
  {
    caseKey: 'new-unmatched-order-while-connected-is-pending',
    decisionIds: ['SHP-17'],
    label: 'order created after the courier connected with no matched shipment',
    facts: { orderCreatedAfterConnection: true, shipments: [] },
    expected: { revenueState: 'PENDING_UNVERIFIED', newAssumedEntry: false },
    byMode: {
      NO_COURIER: {
        facts: { orderCreatedAfterConnection: false },
        expected: { revenueState: 'ASSUMED', newAssumedEntry: true },
      },
    },
    engine: { bosta: { connected: true }, revenueState: 'PENDING_UNVERIFIED' },
  },
  {
    caseKey: 'assumed-before-connection-stays-assumed',
    decisionIds: ['SHP-18', 'REV-02'],
    label: 'order Assumed before the courier connected, history import finished, no match',
    facts: { assumedBeforeConnection: true, historyImportComplete: true, shipments: [] },
    expected: { revenueState: 'ASSUMED', downgradedToPending: false },
    byMode: {
      NO_COURIER: { facts: { assumedBeforeConnection: true, historyImportComplete: false } },
    },
    engine: { bosta: { connected: true, assumedBeforeConnection: true }, revenueState: 'ASSUMED' },
  },
];

function expand(family: string, cases: ShipmentCase[], engineIssue: string): CatalogueEntry[] {
  return inBothModes(family, consumedBy, cases, {
    status: 'CONTRACT_ONLY',
    engineIssue,
  }).map((entry) => {
    const source = cases.find((c) => c.caseKey === entry.caseKey);
    const engine = source?.engine;
    const noEngineCase = entry.courierMode === 'NO_COURIER' && source;
    // The no-courier counterpart of every engine case is itself engine-checkable (REV-02).
    if (!engine || !source) return entry;
    if (noEngineCase) {
      return {
        ...entry,
        status: 'ENGINE_TESTED',
        engineIssue: undefined,
        facts: { ...entry.facts, engineInput: { ...order, courier: { connected: false } } },
        expected: {
          ...entry.expected,
          engineExpected: { revenueState: 'ASSUMED', demandEligible: true },
        },
      };
    }
    return {
      ...entry,
      status: 'ENGINE_TESTED',
      engineIssue: undefined,
      facts: { ...entry.facts, engineInput: { ...order, courier: engine.bosta } },
      expected: {
        ...entry.expected,
        engineExpected: {
          revenueState: engine.revenueState,
          demandEligible: true,
          reasons: engine.reasons ?? [],
        },
      },
    };
  });
}

export const FXT_SHP_001: CatalogueEntry[] = expand('FXT-SHP-001', matching, 'AHM-208');
export const FXT_SHP_002: CatalogueEntry[] = expand('FXT-SHP-002', states, 'AHM-209');
