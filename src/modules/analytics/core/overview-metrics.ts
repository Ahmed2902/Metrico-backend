import { buildMetric, type Metric } from '../../analytics-core/index.js';

interface CommercePeriod {
  orders: number;
  netOrderValue: number;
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
}

export interface OverviewMetricsInput {
  current: { commerce: CommercePeriod; profit: ProfitPeriod; ads: AdEvidence };
  comparison: { commerce: CommercePeriod; profit: ProfitPeriod; ads: AdEvidence };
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
  const previousHasOrders = comparison.commerce.orders > 0;
  const prev = (value: number | null) => (previousHasOrders ? value : null);
  const prevAds = (value: number | null) => (comparison.ads.evidenceAvailable ? value : null);

  const mer = (c: CommercePeriod, a: AdEvidence) =>
    a.evidenceAvailable && a.spend > 0 ? c.netOrderValue / a.spend : null;

  return {
    revenue: buildMetric({
      value: current.commerce.netOrderValue,
      previous: prev(comparison.commerce.netOrderValue),
      goodWhen: 'up',
      sources: ['SHOPIFY'],
    }),
    orders: buildMetric({
      value: current.commerce.orders,
      previous: prev(comparison.commerce.orders),
      goodWhen: 'up',
      sources: ['SHOPIFY'],
    }),
    aov: buildMetric({
      value: current.commerce.aov,
      previous: prev(comparison.commerce.aov),
      goodWhen: 'up',
      sources: ['SHOPIFY'],
    }),
    units: buildMetric({
      value: current.commerce.units,
      previous: prev(comparison.commerce.units),
      goodWhen: 'up',
      sources: ['SHOPIFY'],
    }),
    refunds: buildMetric({
      value: current.commerce.refunds,
      previous: prev(comparison.commerce.refunds),
      goodWhen: 'down',
      sources: ['SHOPIFY'],
    }),
    adSpend: buildMetric({
      value: current.ads.evidenceAvailable ? current.ads.spend : null,
      previous: prevAds(comparison.ads.spend),
      goodWhen: 'down',
      sources: ['META'],
    }),
    blendedRoas: buildMetric({
      value: mer(current.commerce, current.ads),
      previous: prevAds(prev(mer(comparison.commerce, comparison.ads))),
      goodWhen: 'up',
      sources: ['SHOPIFY', 'META'],
    }),
    contributionAfterAds: buildMetric({
      value: current.profit.contributionAfterAds,
      previous: prevAds(prev(comparison.profit.contributionAfterAds)),
      goodWhen: 'up',
      sources: ['SHOPIFY', 'META'],
    }),
  };
}
