import { buildMetric, unionMissing, type Metric, type MetricMissing, type MetricSeries, type UnknownReasons } from '../../analytics-core/index.js';

interface CommercePeriod {
  orders: number;
  /** Net sales of the orders placed, without VAT and shipping. Null when one order cannot be read. */
  netSales: number | null;
  knownNetSales: number;
  aov: number | null;
  units: number;
  refunds: number;
}

interface ProfitPeriod {
  contributionBeforeAds: number | null;
  contributionAfterAds: number | null;
  adSpend: number;
}

interface AdEvidence {
  evidenceAvailable: boolean;
  spend: number;
  knownSpend?: number | null;
}

export interface OverviewMetricsInput {
  current: { commerce: CommercePeriod; profit: ProfitPeriod; ads: AdEvidence };
  comparison: { commerce: CommercePeriod; profit: ProfitPeriod; ads: AdEvidence };
  /** Daily series by metric key. A metric without one (contribution has no daily cost split) has series null. */
  series?: Partial<Record<string, MetricSeries>>;
  /** The ad platforms behind the spend. */
  adSources?: string[];
  /** What the spend, the sales and the profit before ads lack, in the codes of the profit and loss page. */
  missing?: { adSpend: readonly MetricMissing[]; sales: readonly MetricMissing[]; profit: readonly MetricMissing[] };
}

const INTEGRATIONS = '/app/integrations#shopify-integration';
const WHY: Partial<Record<NonNullable<UnknownReasons['contributionBeforeAds']>, MetricMissing>> = {
  TAX_NOT_READ: { code: 'TAX_NOT_READ', count: null, fixPath: INTEGRATIONS },
  UNREADABLE_LINES: { code: 'LINE_NOT_READABLE', count: null, fixPath: INTEGRATIONS },
  MISSING_COST: { code: 'PRODUCT_COST', count: null, fixPath: '/app/finance?tab=costs' },
};

/** Why the sales and the profit before ads of a period are not whole. Nothing for a figure that is still being worked out. */
export function overviewMissing(netSales: number | null, profit: { contributionBeforeAds: number | null; unknownReasons?: UnknownReasons }) {
  const reason = (key: 'netProductRevenue' | 'contributionBeforeAds') => WHY[profit.unknownReasons?.[key] as keyof typeof WHY];
  // Every line can be read, so what is not known is money given back without naming a product.
  const sales = netSales === null ? [reason('netProductRevenue') ?? { code: 'REFUND_WITHOUT_PRODUCT', count: null, fixPath: '/app/orders' }] : [];
  const before = profit.contributionBeforeAds === null ? reason('contributionBeforeAds') : undefined;
  return { sales, profit: before ? [before] : [] };
}

/**
 * Home screen metrics in the shared metric shape (AHM-315). Serialises numbers the overview already computes.
 *
 * - A previous period with no orders is null, never 0.
 * - Ad spend, return on ad spend and contribution after ads are only known when ad evidence exists for that period.
 * - Contribution is Unknown when a product cost is missing, never 0.
 */
export function buildOverviewMetrics(input: OverviewMetricsInput): Record<string, Metric> {
  const { current, comparison } = input;
  const series = (key: string) => input.series?.[key] ?? null;
  const adSources = input.adSources ?? ['META'];
  const sales = [...(input.missing?.sales ?? [])];
  const spend = [...(input.missing?.adSpend ?? [])];
  const previousHasOrders = comparison.commerce.orders > 0;
  const prev = (value: number | null) => (previousHasOrders ? value : null);
  const prevAds = (value: number | null) => (comparison.ads.evidenceAvailable ? value : null);

  const mer = (c: CommercePeriod, a: AdEvidence) =>
    a.evidenceAvailable && a.spend > 0 && c.netSales !== null ? c.netSales / a.spend : null;

  return {
    revenue: buildMetric({
      series: series('revenue'),
      value: current.commerce.netSales,
      knownValue: current.commerce.netSales === null ? current.commerce.knownNetSales : null,
      missing: sales,
      previous: prev(comparison.commerce.netSales),
      goodWhen: 'up',
      sources: ['SHOPIFY'],
    }),
    orders: buildMetric({
      series: series('orders'),
      value: current.commerce.orders,
      previous: prev(comparison.commerce.orders),
      goodWhen: 'up',
      sources: ['SHOPIFY'],
    }),
    aov: buildMetric({
      series: series('aov'),
      value: current.commerce.aov,
      missing: current.commerce.aov === null ? sales : [],
      previous: prev(comparison.commerce.aov),
      goodWhen: 'up',
      sources: ['SHOPIFY'],
    }),
    units: buildMetric({
      series: series('units'),
      value: current.commerce.units,
      previous: prev(comparison.commerce.units),
      goodWhen: 'up',
      sources: ['SHOPIFY'],
    }),
    refunds: buildMetric({
      series: series('refunds'),
      value: current.commerce.refunds,
      previous: prev(comparison.commerce.refunds),
      goodWhen: 'down',
      sources: ['SHOPIFY'],
    }),
    adSpend: buildMetric({
      series: series('adSpend'),
      value: current.ads.evidenceAvailable ? current.ads.spend : null,
      knownValue: current.ads.knownSpend ?? null,
      missing: spend,
      previous: prevAds(comparison.ads.spend),
      goodWhen: 'down',
      sources: adSources,
    }),
    blendedRoas: buildMetric({
      series: series('blendedRoas'),
      value: mer(current.commerce, current.ads),
      missing: unionMissing(sales, spend),
      previous: prevAds(prev(mer(comparison.commerce, comparison.ads))),
      goodWhen: 'up',
      sources: ['SHOPIFY', ...adSources],
    }),
    contributionAfterAds: buildMetric({
      series: series('contributionAfterAds'),
      value: current.profit.contributionAfterAds,
      missing: unionMissing(input.missing?.profit, spend),
      previous: prevAds(prev(comparison.profit.contributionAfterAds)),
      goodWhen: 'up',
      sources: ['SHOPIFY', ...adSources],
    }),
  };
}
