/**
 * FXT-REV-003: return-loss cost cases for REV-19, REV-20, REV-21 (AHM-113 addendum, AHM-167).
 * Synthetic data only. Amounts are EGP major units unless a currency is stated.
 *
 * Product: unit cost 300. Configured packaging 12. Outbound shipping retained by courier 45,
 * merchant-paid return shipping 40, handling 15, restocking 10, inspection 5.
 * Cost evidence comes from a `BOSTA_CHARGE` when Bosta is connected and from a
 * `MERCHANT_ENTERED` record (with a reference) when no courier is connected.
 * Engine: `resolveReturnLoss` in src/modules/costs/return-loss.ts (AHM-183), asserted in
 * tests/modules/costs/return-loss.test.ts.
 */
import { inBothModes, type CatalogueEntry, type ModeCase } from './catalogue.js';

const source = { NO_COURIER: 'MERCHANT_ENTERED', BOSTA: 'BOSTA_CHARGE' } as const;
const evidence = (mode: 'NO_COURIER' | 'BOSTA') => ({ source: source[mode], evidenced: true });

const cost = (
  mode: 'NO_COURIER' | 'BOSTA',
  component: string,
  amount: number,
  extra: Record<string, unknown> = {},
) => ({ component, amount, currency: 'EGP', ...evidence(mode), confirmed: true, ...extra });

const byModeCosts = (
  build: (mode: 'NO_COURIER' | 'BOSTA') => Array<Record<string, unknown>>,
): ModeCase['byMode'] => ({
  NO_COURIER: { facts: { costs: build('NO_COURIER') } },
  BOSTA: { facts: { costs: build('BOSTA') } },
});

const base = { unitCost: 300, quantity: 1, currency: 'EGP' };

const cases: ModeCase[] = [
  {
    caseKey: 'recoverable-product-is-not-a-loss',
    decisionIds: ['REV-19', 'REV-20'],
    label: 'returned order, inspection says recoverable, packaging configured',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true, packagingConfigured: 12 },
    byMode: byModeCosts((m) => [cost(m, 'PACKAGING', 12)]),
    expected: {
      productCostTreatment: 'NOT_A_LOSS',
      productCostInReturnLoss: 0,
      productCostInCogs: 0,
      returnLoss: { status: 'KNOWN', total: 12, components: { PACKAGING: 12 } },
    },
  },
  {
    caseKey: 'lost-product-stays-in-cogs',
    decisionIds: ['REV-19', 'REV-20'],
    label: 'returned order, inspection says lost or unrecoverable',
    facts: { ...base, condition: 'LOST', restocked: false, packagingConfigured: 12 },
    byMode: byModeCosts((m) => [cost(m, 'PACKAGING', 12)]),
    expected: {
      productCostTreatment: 'CANONICAL_COGS',
      productCostInReturnLoss: 0,
      productCostInCogs: 300,
      productCostCountedTimes: 1,
      returnLoss: { status: 'KNOWN', total: 12, components: { PACKAGING: 12 } },
    },
  },
  {
    caseKey: 'uninspected-condition-is-unknown',
    decisionIds: ['REV-20', 'REV-21'],
    label: 'returned order with no inspection evidence',
    facts: { ...base, condition: 'UNINSPECTED', costs: [] },
    expected: {
      productCostTreatment: 'UNKNOWN',
      returnLoss: { status: 'UNKNOWN', total: null, components: {} },
    },
  },
  {
    caseKey: 'packaging-not-configured-is-no-component',
    decisionIds: ['REV-20', 'REV-21'],
    label: 'returned order, merchant never configured packaging cost',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true, packagingConfigured: null },
    byMode: byModeCosts((m) => [cost(m, 'OUTBOUND_SHIPPING_RETAINED', 45)]),
    expected: {
      returnLoss: { status: 'KNOWN', total: 45, components: { OUTBOUND_SHIPPING_RETAINED: 45 } },
      omittedComponents: ['PACKAGING'],
    },
  },
  {
    caseKey: 'outbound-shipping-retained-evidenced',
    decisionIds: ['REV-21'],
    label: 'returned order, outbound shipping retained by the courier is evidenced',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [cost(m, 'OUTBOUND_SHIPPING_RETAINED', 45)]),
    expected: {
      returnLoss: { status: 'KNOWN', total: 45, components: { OUTBOUND_SHIPPING_RETAINED: 45 } },
    },
  },
  {
    caseKey: 'outbound-shipping-without-evidence-is-incomplete',
    decisionIds: ['REV-19', 'REV-21'],
    label: 'returned order, outbound shipping borne but no charge evidence, packaging known',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true, packagingConfigured: 12 },
    byMode: byModeCosts((m) => [
      cost(m, 'PACKAGING', 12),
      {
        component: 'OUTBOUND_SHIPPING_RETAINED',
        amount: null,
        currency: 'EGP',
        evidenced: false,
        confirmed: false,
      },
    ]),
    expected: {
      returnLoss: {
        status: 'INCOMPLETE',
        total: null,
        knownSubtotal: 12,
        unknownComponents: ['OUTBOUND_SHIPPING_RETAINED'],
        components: { PACKAGING: 12 },
      },
    },
  },
  {
    caseKey: 'merchant-paid-return-shipping',
    decisionIds: ['REV-21'],
    label: 'returned order, merchant paid return shipping',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [cost(m, 'RETURN_SHIPPING', 40)]),
    expected: { returnLoss: { status: 'KNOWN', total: 40, components: { RETURN_SHIPPING: 40 } } },
  },
  {
    caseKey: 'handling-restocking-inspection-fees',
    decisionIds: ['REV-21'],
    label: 'returned order with handling, restocking and inspection fees',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [
      cost(m, 'HANDLING', 15),
      cost(m, 'RESTOCKING', 10),
      cost(m, 'INSPECTION', 5),
    ]),
    expected: {
      returnLoss: {
        status: 'KNOWN',
        total: 30,
        components: { HANDLING: 15, RESTOCKING: 10, INSPECTION: 5 },
      },
    },
  },
  {
    caseKey: 'unconfirmed-cost-is-not-recognised-yet',
    decisionIds: ['REV-19'],
    label: 'returned order, return shipping charge incurred but not yet confirmed',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [cost(m, 'RETURN_SHIPPING', 40, { confirmed: false })]),
    expected: {
      returnLoss: {
        status: 'PENDING_CONFIRMATION',
        recognisedTotal: 0,
        pendingTotal: 40,
        components: {},
      },
    },
  },
  {
    caseKey: 'recognised-on-confirmation-date',
    decisionIds: ['REV-19'],
    label: 'returned order, cost incurred on 3 December and confirmed on 5 December',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [
      cost(m, 'RETURN_SHIPPING', 40, { incurredAt: '2026-12-03', confirmedAt: '2026-12-05' }),
    ]),
    expected: {
      returnLoss: {
        status: 'KNOWN',
        total: 40,
        components: { RETURN_SHIPPING: 40 },
        recognisedOn: '2026-12-05',
      },
      originalSaleChanged: false,
      refundMetricsChanged: false,
      revenueReversalMetricsChanged: false,
    },
  },
  {
    caseKey: 'partial-return-attaches-to-shipment-not-product',
    decisionIds: ['REV-21'],
    label: 'two-shipment order, one shipment partially returned, charge on that shipment only',
    facts: {
      ...base,
      condition: 'RECOVERABLE',
      restocked: true,
      shipments: ['S1', 'S2'],
      returnedShipment: 'S2',
    },
    byMode: byModeCosts((m) => [cost(m, 'RETURN_SHIPPING', 40, { attachedTo: 'S2' })]),
    expected: {
      returnLoss: { status: 'KNOWN', total: 40, components: { RETURN_SHIPPING: 40 } },
      attachedTo: 'S2',
      productLineAllocation: null,
    },
  },
  {
    caseKey: 'explicit-source-allocation-to-product-lines',
    decisionIds: ['REV-21'],
    label: 'return charge with explicit per-line allocation from the source',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [
      cost(m, 'RETURN_SHIPPING', 40, { allocation: { 'line-a': 30, 'line-b': 10 } }),
    ]),
    expected: {
      returnLoss: { status: 'KNOWN', total: 40, components: { RETURN_SHIPPING: 40 } },
      productLineAllocation: { 'line-a': 30, 'line-b': 10 },
    },
  },
  {
    caseKey: 'replayed-event-counts-once',
    decisionIds: ['REV-19', 'REV-21'],
    label: 'same return charge event delivered twice',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [
      cost(m, 'RETURN_SHIPPING', 40, { eventId: 'evt-1' }),
      cost(m, 'RETURN_SHIPPING', 40, { eventId: 'evt-1' }),
    ]),
    expected: {
      returnLoss: { status: 'KNOWN', total: 40, components: { RETURN_SHIPPING: 40 } },
      duplicatesIgnored: 1,
    },
  },
  {
    caseKey: 'correction-keeps-provenance',
    decisionIds: ['REV-21'],
    label: 'return charge corrected from 40 to 35',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [
      cost(m, 'RETURN_SHIPPING', 40, { eventId: 'evt-1' }),
      cost(m, 'RETURN_SHIPPING', -40, { eventId: 'evt-2', reverses: 'evt-1' }),
      cost(m, 'RETURN_SHIPPING', 35, { eventId: 'evt-3', corrects: 'evt-1' }),
    ]),
    expected: {
      returnLoss: { status: 'KNOWN', total: 35, components: { RETURN_SHIPPING: 35 } },
      provenanceEntries: 3,
    },
  },
  {
    caseKey: 'foreign-currency-keeps-its-currency',
    decisionIds: ['REV-21'],
    label: 'return charge billed in USD for an EGP store',
    facts: { ...base, condition: 'RECOVERABLE', restocked: true },
    byMode: byModeCosts((m) => [{ ...cost(m, 'RETURN_SHIPPING', 5), currency: 'USD' }]),
    expected: {
      returnLoss: { status: 'KNOWN', totalsByCurrency: { USD: 5 }, converted: false },
    },
  },
];

export const FXT_REV_003: CatalogueEntry[] = inBothModes(
  'FXT-REV-003',
  ['tests/modules/fixtures/fixture-catalogue.test.ts'],
  cases,
  { status: 'ENGINE_TESTED' },
);
