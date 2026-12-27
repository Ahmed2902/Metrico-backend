import type { RecommendationAttributionPrecision, RecommendationDraft } from '../intelligence.types.js';
import type { EvidenceItem, EvidenceUnit, ValueState } from './finding.types.js';

const MAX_ITEMS = 60;
const MAX_DEPTH = 3;
const MAX_TEXT = 120;
const SKIP_KEYS = new Set(['source', 'currency', 'interpretation']);

export const PRECISION_SOURCE_LABELS: Record<RecommendationAttributionPrecision, string> = {
  META_PROVIDER: 'Meta (provider-reported)',
  PROVIDER_REPORTED: 'Ad platform (provider-reported)',
  EXACT_PRODUCT: 'Shopify product sales with mapped ad spend',
  SHARED_MULTI_PRODUCT: 'Ad spend shared across products (not split)',
  COLLECTION: 'Collection-level ad spend',
  STORE: 'Store-level totals',
  FIRST_PARTY_OBSERVED: 'Metrico Pixel (observed)',
  SHOPIFY_COMMERCE: 'Shopify orders',
  UNKNOWN: 'Source not known',
};

const WORDS: Record<string, string> = { roas: 'ROAS', cpa: 'CPA', ctr: 'CTR', cpc: 'CPC', cpm: 'CPM', ad: 'Ad', ads: 'Ads', id: 'ID', url: 'URL' };
const CURRENCY_LEAVES = new Set([
  'amountDue', 'amountLate', 'amountUpcoming', 'shortBy', 'lowestBalance', 'balanceEntered', 'lowCashLevel', 'paymentAmount', 'adSpendPlanned', 'limitAmount', 'actualAmount', 'remainingFunds', 'spendCap', 'spendLimit', 'averageDailySpend',
  'spend', 'revenue', 'netRevenue', 'purchaseValue', 'cpa', 'cpc', 'cpm', 'orderValue', 'refunds', 'discounts',
  'contributionBeforeAds', 'contributionAfterAds', 'netProfit', 'revenueBase', 'shippingLoss', 'previousShippingLoss', 'shippingCharged', 'shippingCost', 'knownFeeCost', 'knownProductCost', 'cost', 'previousCost', 'previousNetRevenue', 'mappedMetaSpend', 'sharedAdSpend', 'mappedProviderValue', 'totalMetaSpend', 'revenuePerCustomer', 'baselineRevenuePerCustomer', 'breakEvenCpa', 'budgetAmount', 'contributionPerOrder', 'adCostPerOrder',
  'salesSoFar', 'projectedSales', 'monthlySalesTarget', 'neededPerDay', 'expectedPerDay', 'pricePerUnit', 'costPerUnit', 'productLoss',
  'targetCostPerOrder', 'previousPrice', 'currentPrice', 'previousProfitPerDay', 'profitPerDay',
]);
const COUNT_LEAVES = new Set([
  'soldUnits', 'previousSoldUnits', 'refundedUnits', 'available', 'impressions', 'reach', 'clicks', 'purchases', 'units', 'orders', 'newOrders', 'returningOrders', 'unknownCustomerOrders',
  'sessions', 'lines', 'linesWithCost', 'feeLines', 'feeLinesKnown', 'productViewSessions', 'addToCartSessions', 'cartViewSessions', 'checkoutStartSessions', 'checkoutCompletedSessions',
  'linkedPurchaseSessions', 'checkoutStartSessions', 'baselineCheckoutStartSessions', 'storePurchaseSessions', 'accepted', 'failed', 'shopifyOrders', 'previousAccepted', 'previousShopifyOrders', 'failedOrders', 'notQueuedOrders', 'excludedOrders', 'late', 'finished', 'stockAvailable', 'plays', 'sourceRowCount', 'customers', 'previousCustomers', 'cohortMonth', 'creditedOrders', 'heldDecisions', 'refusedOrders', 'returnedParcels', 'wrongAddressParcels', 'finishedParcels', 'previousUnits',
]);

/** What a number means, keyed by the last part of the evidence path. Plain words, one sentence, no jargon. */
const EXPLANATIONS: Record<string, string> = {
  creditedRoas: 'Product revenue of the orders Metrico’s own pixel credits to this campaign, divided by what was spent. It is Metrico’s number, not the ad platform’s.',
  creditedOrders: 'Orders Metrico’s own pixel credits to this campaign.',
  orderValueRoas: 'Order totals (with tax and shipping) credited to this campaign, divided by spend. The basis ad platforms report on.',
  providerRoas: 'Purchase value the ad platform reported, divided by what was spent. It is the platform’s own number, not Shopify’s.',
  breakEvenRoas: 'The return the ads must reach to pay for themselves after product cost, shipping, fees and returns.',
  breakEvenCpa: 'The most one order can cost in ads before it loses money.',
  contributionRatio: 'Share of product revenue left after product cost, shipping, payment fees and expected returns, before ad spend.',
  coveredSpendShare: 'Share of this campaign’s spend that goes to products whose costs are known. Below 90% the break-even is partial.',
  shortfall: 'How far below break-even the campaign returned, as a share of break-even.',
  headroom: 'How far above break-even the campaign returned, as a share of break-even.',
  cutShare: 'The share of budget the decision suggests taking off.',
  raiseShare: 'The share of budget the decision suggests adding.',
  budgetAmount: 'The campaign’s budget as set on the ad platform.',
  roas: 'Purchase value the ad platform reported, divided by what was spent. It is the platform’s own number, not Shopify’s.',
  cpa: 'Money spent per purchase the ad platform reported.',
  ctr: 'Share of people who saw the ad and clicked it.',
  cpc: 'Money spent per click.',
  cpm: 'Money spent per thousand times the ad was shown.',
  frequency: 'How many times the same person saw the ad on average.',
  spend: 'Money spent on ads in the period.',
  impressions: 'Times the ad was shown.',
  clicks: 'Clicks on the ad.',
  purchases: 'Purchases counted in the period.',
  purchaseValue: 'Value of the purchases the ad platform reported.',
  refundRate: 'Refunded value as a share of order value plus refunds.',
  discountRate: 'Discount value as a share of order value plus discounts.',
  contributionPerOrder: 'What one order leaves after the discount, product cost, shipping, fees and returns, before ad spend. It is also the most ads could cost per order before the sale loses money.',
  adCostPerOrder: 'Ad spend divided by orders across the whole store in the same period.',
  profitPerDay: 'Profit after product cost, discounts and refunds since the price changed, per day the product could be bought.',
  previousProfitPerDay: 'The same profit per day in the days before the price changed.',
  returningOrderShare: 'Share of orders from customers who had ordered before, among orders where the customer is known.',
  knownCustomerCoverage: 'Share of orders where Metrico could tell whether the customer was new or returning.',
  repeatRate: 'Share of customers who ordered again.',
  retentionRate: 'Share of a group of first-time customers who ordered again.',
  costCoverage: 'Share of sold lines that have a product cost. Profit is only shown when this is complete.',
  cogsCoverage: 'Share of sold lines that have a product cost.',
  mappingCoverage: 'Share of Meta spend that is mapped to a product.',
  mappedSpendShare: 'Share of the spend that is mapped to products.',
  spendShare: 'Share of all ad spend.',
  revenueShare: 'Share of all revenue.',
  unknownShare: 'Share that Metrico could not work out, so it is shown as unknown rather than guessed.',
  failureRate: 'Share of finished deliveries that failed.',
  gapRate: 'Share of Shopify orders that no ad platform acknowledged.',
  heldDecisions: 'Cut or scale decisions Metrico is holding back for this platform until its tracking is fixed.',
  unexplainedGapRate: 'Share of Shopify orders missing at the platform with no recorded reason (not skipped or waiting).',
  lateShare: 'Share of purchases that reached the platform more than 24 hours after the order.',
  purchaseRate: 'Share of sessions that ended in a purchase.',
  linkedPurchaseRate: 'Share of ad-touched sessions that ended in a purchase Metrico could link.',
  cartAbandonmentRate: 'Share of carts that did not reach checkout.',
  checkoutAbandonmentRate: 'Share of started checkouts that did not finish.',
  viewToCartRate: 'Share of product viewers who added the product to the cart.',
  remainingFunds: 'What the ad account can still spend before its balance or spending limit runs out, as of the last sync.',
  spendCap: 'The most this ad account may spend in total, as set on the ad platform.',
  averageDailySpend: 'Ad spend of the last 7 full days, divided by 7.',
  spendDaysLeft: 'What is left, divided by the average daily spend.',
  spendLimit: 'The daily ad spend limit set in the Business Brain.',
  dailyAverage: 'Refused parcels on a usual day, averaged over the days before today.',
  averageOverDays: 'How many days the average is taken over.',
  wrongAddressSharePercent: 'Share of returned parcels that came back because of a wrong or incomplete address.',
  previousWrongAddressSharePercent: 'The same share in the period before.',
  areaReturnRatePercent: 'Share of finished parcels to this area that came back.',
  storeReturnRatePercent: 'Share of all finished parcels that came back.',
  limitAmount: 'The limit set in the Business Brain, in the store currency.',
  actualAmount: 'The measured value over the last 30 days, in the store currency.',
  limitPercent: 'The limit set in the Business Brain, in percent.',
  actualPercent: 'The measured value over the last 30 days, in percent.',
  daysOfCover: 'How many days the current stock lasts at the recent sales pace.',
  daysCover: 'How many days the current stock lasts at the recent sales pace.',
  leadTimeDays: 'Days between placing a reorder and receiving it.',
  targetCostPerOrder: 'The target cost per order set in the Business Brain.',
  salesSoFar: 'Net sales counted this month up to today.',
  projectedSales: 'Where net sales end this month at the pace so far.',
  monthlySalesTarget: 'The monthly sales target set in the Business Brain.',
  neededPerDay: 'What each remaining day has to bring to reach the target.',
  expectedPerDay: 'What a remaining day brings at the current pace.',
  pricePerUnit: 'What one unit brought in on average after discounts and refunds.',
  costPerUnit: 'The product cost of one unit.',
  refundedShare: 'Share of the units sold in the period that were refunded.',
  storeRefundedShare: 'The same share across every product.',
  pairOrders: 'Orders of the last 90 days that had both products.',
  ordersWithProduct: 'Orders of the last 90 days with this product.',
  ordersWithoutPartner: 'Of those, the orders without the other product.',
  timesMoreThanChance: 'How many times more often the two are in one order than they would be by chance.',
  ordersRead: 'Orders the analysis read.',
  netProfit: 'Net revenue and shipping charged, minus every known cost.',
  netRevenue: 'Product sales after discounts and refunds, before shipping.',
  contributionAfterAds: 'Profit from sales after product cost, shipping, fees and ad spend.',
  contributionBeforeAds: 'Profit from sales after product cost, shipping and fees, before ad spend.',
  marginPercent: 'Net profit as a percent of net revenue plus shipping charged.',
  marginRatio: 'Net profit as a share of net revenue plus shipping charged, for that week.',
  adSpendShare: 'Ad spend as a share of net revenue, for that week.',
  productCostShare: 'Product cost as a share of net revenue, for that week.',
  firstWeek: 'The value in the oldest of the weeks compared.',
  latestWeek: 'The value in the newest of the weeks compared.',
  worseWeeks: 'How many week-to-week steps moved in the worse direction.',
};

function explanationFor(path: string): string | null {
  const parts = path.split('.');
  const leaf = parts[parts.length - 1]!;
  if (parts.includes('changes')) return 'Change against the comparison period, as a fraction of the earlier value (0.2 = 20% higher).';
  return EXPLANATIONS[leaf] ?? null;
}

function humanise(path: string): string {
  const words = path
    .split('.')
    .flatMap((part) => part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/))
    .filter(Boolean)
    .map((word) => WORDS[word.toLowerCase()] ?? word.toLowerCase());
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function unitFor(path: string, hasCurrency: boolean): EvidenceUnit {
  const parts = path.split('.');
  const leaf = parts[parts.length - 1]!;
  // Changes are relative (a fraction of the earlier value), whatever the metric is.
  if (parts.includes('changes') || /(Change|Delta)$/.test(leaf)) return 'RATIO';
  if (/(Rate|Share|Coverage|Confidence|Ratio|Quality)$/.test(leaf)) return 'RATIO';
  if (/days/i.test(leaf)) return 'DAYS';
  if (CURRENCY_LEAVES.has(leaf)) return hasCurrency ? 'CURRENCY' : 'NUMBER';
  if (COUNT_LEAVES.has(leaf) || /(Sessions|Count)$/.test(leaf)) return 'COUNT';
  return 'NUMBER';
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * Pairs a number with the same number in the earlier period: `current.x` with `comparison.x`, and `cost` with
 * `previousCost` (or `baselineCost`) next to it. The earlier item stays in the list too; this only adds the movement.
 */
function pairWithPrevious(items: EvidenceItem[]): void {
  const byKey = new Map(items.map((item) => [item.key, item]));
  const attach = (target: EvidenceItem | undefined, earlier: EvidenceItem) => {
    if (!target || target === earlier || target.previous) return;
    target.previous = { value: earlier.value, state: earlier.state };
    if (typeof target.value === 'number' && typeof earlier.value === 'number') {
      const absolute = target.value - earlier.value;
      target.change = { absolute, percent: earlier.value !== 0 ? absolute / Math.abs(earlier.value) : null };
    }
  };
  for (const item of items) {
    if (item.key.startsWith('comparison.')) attach(byKey.get(`current.${item.key.slice('comparison.'.length)}`), item);
    const parts = item.key.split('.');
    const leaf = parts[parts.length - 1]!;
    const match = /^(?:previous|baseline)([A-Z].*)$/.exec(leaf);
    if (match) attach(byKey.get([...parts.slice(0, -1), lowerFirst(match[1]!)].join('.')), item);
  }
}

/**
 * Turns a rule's free-form evidence into a flat, labelled list. A null or non-finite number becomes an
 * UNKNOWN item with a null value, never 0. Items that depend on partly covered inputs are PARTIAL.
 */
export function evidenceItems(draft: Pick<RecommendationDraft, 'evidence' | 'attributionPrecision' | 'limitations'>): EvidenceItem[] {
  const evidence = draft.evidence ?? {};
  const currency = typeof evidence.currency === 'string' && evidence.currency.length > 0;
  const source = PRECISION_SOURCE_LABELS[draft.attributionPrecision] ?? PRECISION_SOURCE_LABELS.UNKNOWN;
  const mappingPartial = draft.limitations.some((l) => l.code === 'MAPPING_COVERAGE_PARTIAL' || l.code === 'MAPPING_COVERAGE_VERY_LOW');
  const costCoverage = typeof evidence.costCoverage === 'number' ? evidence.costCoverage : null;
  const costPartial = costCoverage !== null && costCoverage < 1;

  const stateOf = (path: string): ValueState => {
    const leaf = path.split('.').pop()!;
    if (mappingPartial && /^mapped|^mapping/i.test(leaf) && !/Coverage|Confidence$/.test(leaf)) return 'PARTIAL';
    if (costPartial && /contribution|cost/i.test(leaf) && !/Coverage$/.test(leaf)) return 'PARTIAL';
    return 'KNOWN';
  };

  const items: EvidenceItem[] = [];
  const push = (key: string, value: EvidenceItem['value'], unit: EvidenceUnit, state: ValueState) => {
    if (items.length >= MAX_ITEMS) return;
    items.push({ key, label: humanise(key), value, unit, state, source, explanation: explanationFor(key), previous: null, change: null });
  };

  const walk = (path: string, value: unknown, depth: number) => {
    if (value === undefined) return;
    if (value === null) return push(path, null, unitFor(path, currency), 'UNKNOWN');
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return push(path, null, unitFor(path, currency), 'UNKNOWN');
      return push(path, value, unitFor(path, currency), stateOf(path));
    }
    if (typeof value === 'string') return push(path, value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value, 'TEXT', 'KNOWN');
    if (typeof value === 'boolean') return push(path, value, 'TEXT', 'KNOWN');
    if (value instanceof Date) return push(path, value.toISOString(), 'DATE', 'KNOWN');
    if (Array.isArray(value)) return push(`${path}.count`, value.length, 'COUNT', 'KNOWN');
    if (typeof value === 'object') {
      if (depth >= MAX_DEPTH) return;
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (depth === 0 && SKIP_KEYS.has(key)) continue;
        walk(path ? `${path}.${key}` : key, child, depth + 1);
      }
    }
  };
  walk('', evidence, 0);
  pairWithPrevious(items);
  return items;
}
