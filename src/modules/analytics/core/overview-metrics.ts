import { buildMetric, type Metric, type MetricSeries } from '../../analytics-core/index.js';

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
      previous: prevAds(comparison.ads.spend),
      goodWhen: 'down',
      sources: adSources,
    }),
    blendedRoas: buildMetric({
      series: series('blendedRoas'),
      value: mer(current.commerce, current.ads),
      previous: prevAds(prev(mer(comparison.commerce, comparison.ads))),
      goodWhen: 'up',
      sources: ['SHOPIFY', ...adSources],
    }),
    contributionAfterAds: buildMetric({
      series: series('contributionAfterAds'),
      value: current.profit.contributionAfterAds,
      previous: prevAds(prev(comparison.profit.contributionAfterAds)),
      goodWhen: 'up',
      sources: ['SHOPIFY', ...adSources],
    }),
  };
}
