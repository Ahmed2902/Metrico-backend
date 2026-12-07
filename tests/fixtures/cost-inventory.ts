/**
 * FXT-CST-001 (cost and COGS) and FXT-INV-001 (inventory) for REV-14, REV-15, INV-03..07, INV-12,
 * INV-19..21 (AHM-113, AHM-167). Synthetic data only. Amounts are EGP major units.
 * Engines are not built yet (owners: AHM-179 cost model, AHM-183 COGS reversals, AHM-196 stock, AHM-199 demand, AHM-200 valuation), so these are CONTRACT_ONLY: the catalogue test checks the expected
 * facts for consistency. The owning issue adds the engine assertion.
 */
import { inBothModes, type CatalogueEntry, type ModeCase } from './catalogue.js';

const consumedBy = ['tests/modules/fixtures/fixture-catalogue.test.ts'];

const returnCases: ModeCase[] = [
  {
    caseKey: 'return-confirmed-not-restocked-keeps-cogs',
    decisionIds: ['REV-14', 'INV-07'],
    label: 'order returned by the customer, stock not confirmed back by Shopify',
    facts: { unitCost: 300, quantity: 1, returnEvent: 'CONFIRMED', shopifyRestock: false },
    expected: { cogsReversed: 0, cogsRemaining: 300, onHandChange: 0 },
    byMode: {
      NO_COURIER: { facts: { returnEvidence: 'SHOPIFY_RETURN' } },
      BOSTA: { facts: { returnEvidence: 'BOSTA_CUSTOMER_RETURN' } },
    },
  },
  {
    caseKey: 'return-confirmed-and-restocked-reverses-cogs',
    decisionIds: ['REV-14', 'INV-07'],
    label: 'order returned and Shopify confirms the restock',
    facts: { unitCost: 300, quantity: 1, returnEvent: 'CONFIRMED', shopifyRestock: true },
    expected: { cogsReversed: 300, cogsRemaining: 0, onHandChange: 1 },
    byMode: {
      NO_COURIER: { facts: { returnEvidence: 'SHOPIFY_RETURN' } },
      BOSTA: { facts: { returnEvidence: 'BOSTA_CUSTOMER_RETURN' } },
    },
  },
  {
    caseKey: 'unfulfilled-cancellation-reverses-cogs',
    decisionIds: ['REV-14'],
    label: 'order cancelled before fulfilment',
    facts: { unitCost: 300, quantity: 2, fulfilled: false, cancelled: true },
    expected: { cogsReversed: 600, cogsRemaining: 0 },
  },
];

const costCases: CatalogueEntry[] = [
  {
    fixtureId: 'FXT-CST-001/missing-cost-is-unknown-with-coverage',
    family: 'FXT-CST-001',
    caseKey: 'missing-cost-is-unknown-with-coverage',
    decisionIds: ['REV-15'],
    sourceLabel: 'synthetic three-line order, one variant without a cost',
    courierMode: 'INDEPENDENT',
    status: 'ENGINE_TESTED',
    consumedBy: [...consumedBy, 'tests/modules/costs/cost-fixtures.test.ts'],
    facts: {
      lines: [
        { sku: 'A', quantity: 1, unitCost: 100 },
        { sku: 'B', quantity: 2, unitCost: 50 },
        { sku: 'C', quantity: 1, unitCost: null },
      ],
    },
    expected: {
      cogs: {
        status: 'INCOMPLETE',
        total: null,
        knownSubtotal: 200,
        coverage: { known: 2, total: 3 },
      },
    },
  },
  {
    fixtureId: 'FXT-CST-001/all-costs-known',
    family: 'FXT-CST-001',
    caseKey: 'all-costs-known',
    decisionIds: ['REV-15'],
    sourceLabel: 'synthetic two-line order, every variant has a cost',
    courierMode: 'INDEPENDENT',
    status: 'ENGINE_TESTED',
    consumedBy: [...consumedBy, 'tests/modules/costs/cost-fixtures.test.ts'],
    facts: {
      lines: [
        { sku: 'A', quantity: 1, unitCost: 100 },
        { sku: 'B', quantity: 2, unitCost: 50 },
      ],
    },
    expected: {
      cogs: { status: 'KNOWN', total: 200, knownSubtotal: 200, coverage: { known: 2, total: 2 } },
    },
  },
];

export const FXT_CST_001: CatalogueEntry[] = [
  ...costCases,
  ...inBothModes('FXT-CST-001', consumedBy, returnCases, {
    status: 'CONTRACT_ONLY',
    engineIssue: 'AHM-183',
  }),
];

const inv = (
  caseKey: string,
  decisionIds: string[],
  label: string,
  facts: Record<string, unknown>,
  expected: Record<string, unknown>,
  engineIssue: string,
): CatalogueEntry => ({
  fixtureId: `FXT-INV-001/${caseKey}`,
  family: 'FXT-INV-001',
  caseKey,
  decisionIds,
  sourceLabel: `synthetic ${label}`,
  courierMode: 'INDEPENDENT',
  status: 'CONTRACT_ONLY',
  engineIssue,
  consumedBy,
  facts,
  expected,
});

export const FXT_INV_001: CatalogueEntry[] = [
  inv(
    'online-stock-counts-only-confirmed-locations',
    ['INV-03', 'INV-04'],
    'store with three locations: one confirmed online, one null, one false',
    {
      locations: [
        { id: 'L1', active: true, fulfillsOnlineOrders: true, onHand: 10 },
        { id: 'L2', active: true, fulfillsOnlineOrders: null, onHand: 7 },
        { id: 'L3', active: true, fulfillsOnlineOrders: false, onHand: 5 },
      ],
    },
    { onlineStock: 10, physicalStock: 22 },
    'AHM-196',
  ),
  inv(
    'no-online-location-is-unknown-not-zero',
    ['INV-05'],
    'store whose locations are all unconfirmed for online fulfilment',
    { locations: [{ id: 'L1', active: true, fulfillsOnlineOrders: null, onHand: 9 }] },
    { onlineStock: null, physicalStock: 9 },
    'AHM-196',
  ),
  inv(
    'untracked-variant-stays-unknown',
    ['INV-06'],
    'variant with inventory tracking turned off',
    { variant: { tracked: false, continueSelling: true, onHand: null } },
    { onlineStock: null, status: 'UNKNOWN', continueSelling: true },
    'AHM-196',
  ),
  inv(
    'stockout-days-are-not-zero-demand',
    ['INV-12'],
    'product out of stock for 5 of 30 days with 25 units sold on the other days',
    { windowDays: 30, stockoutDays: 5, unitsSold: 25 },
    { observedDays: 25, dailyDemand: 1, missedDemandInferred: false },
    'AHM-199',
  ),
  inv(
    'valuation-separates-on-hand-sellable-and-damaged',
    ['INV-19', 'INV-21'],
    'variant with 10 on hand, 2 damaged, unit cost 50',
    { variant: { onHand: 10, damaged: 2, unitCost: 50 } },
    { onHandValue: 500, sellableValue: 400, damagedValue: 100 },
    'AHM-200',
  ),
  inv(
    'valuation-with-missing-cost-shows-coverage',
    ['INV-20'],
    'two variants, one without a cost',
    {
      variants: [
        { sku: 'A', onHand: 10, unitCost: 50 },
        { sku: 'B', onHand: 4, unitCost: null },
      ],
    },
    {
      valuation: {
        status: 'INCOMPLETE',
        total: null,
        knownSubtotal: 500,
        coverage: { known: 1, total: 2 },
      },
    },
    'AHM-200',
  ),
];
