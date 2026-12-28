import { adCostFactor, type Statement } from './money-statement.js';

/**
 * Business health score (AHM-297). Pure. One number from 0 to 100 made of five parts with fixed weights, each explained.
 *
 * A part whose input is Unknown is left out and the score says "based on N of 5 parts". A gap is never filled with a guess
 * and never scored as 0. Changing one input moves only its own part.
 */
export const HEALTH_CONFIG = {
  weights: { margin: 30, adEfficiency: 25, cash: 15, delivery: 15, dataCoverage: 15 },
  /** Net margin target used when the merchant has set none. */
  defaultTargetMarginPercent: 20,
  /** Return on ad spend from this share of break-even scores 0 ... */
  roasFloor: 0.5,
  /** ... to this share, which scores 100. */
  roasCeiling: 1.5,
  /** Delivery rate that scores 0 and 100. */
  deliveryFloor: 0.5,
  deliveryCeiling: 0.9,
  minClosedParcels: 10,
} as const;

export type PartKey = keyof typeof HEALTH_CONFIG.weights;
export type FixScreen = 'MONEY' | 'ADS' | 'DELIVERY' | 'COSTS';

export interface HealthPart {
  key: PartKey;
  label: string;
  weight: number;
  /** 0 to 100, or null when the part is left out. */
  score: number | null;
  /** The number behind the score (a percent or a ratio), null when left out. */
  value: number | null;
  valueLabel: string;
  /** Why the part is left out; null when it counts. */
  leftOut: string | null;
  fixAt: FixScreen;
  detail: string;
}

const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
const clamp = (n: number) => Math.max(0, Math.min(100, n));
const known = (line: { state: string; amount: number | null }) => (line.state === 'KNOWN' ? line.amount : null);

const LABELS: Record<PartKey, { label: string; fixAt: FixScreen }> = {
  margin: { label: 'Margin', fixAt: 'MONEY' },
  adEfficiency: { label: 'Ad efficiency', fixAt: 'ADS' },
  cash: { label: 'Cash', fixAt: 'DELIVERY' },
  delivery: { label: 'Delivery', fixAt: 'DELIVERY' },
  dataCoverage: { label: 'Data coverage', fixAt: 'COSTS' },
};

function part(key: PartKey, result: { score: number; value: number; valueLabel: string; detail: string } | { leftOut: string }): HealthPart {
  const base = { key, label: LABELS[key].label, weight: HEALTH_CONFIG.weights[key], fixAt: LABELS[key].fixAt };
  if ('leftOut' in result) return { ...base, score: null, value: null, valueLabel: '', leftOut: result.leftOut, detail: result.leftOut };
  return { ...base, score: round(clamp(result.score), 0), value: result.value, valueLabel: result.valueLabel, leftOut: null, detail: result.detail };
}

export function marginPart(statement: Statement, targetMarginPercent: number | null): HealthPart {
  const revenue = known(statement.revenue.netRevenue);
  const profit = known(statement.netProfit);
  if (revenue === null || profit === null || revenue <= 0) return part('margin', { leftOut: 'Net revenue or net profit is Unknown for this period.' });
  const margin = (profit / revenue) * 100;
  const target = targetMarginPercent ?? HEALTH_CONFIG.defaultTargetMarginPercent;
  return part('margin', { score: margin <= 0 ? 0 : (margin / target) * 100, value: round(margin), valueLabel: `${round(margin)}% net margin`, detail: `${round(margin)}% net margin against a ${target}% target${targetMarginPercent === null ? ' (default; set yours in the Brain)' : ''}.` });
}

export function adEfficiencyPart(statement: Statement): HealthPart {
  const revenue = known(statement.revenue.netRevenue);
  const spend = known(statement.adSpend);
  const contribution = known(statement.contributionBeforeAds);
  if (spend === null || revenue === null || contribution === null) return part('adEfficiency', { leftOut: 'Ad spend or product costs are Unknown for this period.' });
  if (spend <= 0) return part('adEfficiency', { leftOut: 'No ad spend in this period.' });
  const roas = revenue / spend;
  if (contribution <= 0) return part('adEfficiency', { score: 0, value: round(roas, 2), valueLabel: `${round(roas, 2)}x return on ad spend`, detail: 'Orders do not cover their own costs before ads, so no ad spend can break even.' });
  const breakEven = (revenue / contribution) * adCostFactor(statement);
  const share = roas / breakEven;
  return part('adEfficiency', {
    score: ((share - HEALTH_CONFIG.roasFloor) / (HEALTH_CONFIG.roasCeiling - HEALTH_CONFIG.roasFloor)) * 100,
    value: round(roas, 2),
    valueLabel: `${round(roas, 2)}x vs ${round(breakEven, 2)}x break-even`,
    detail: `Return on ad spend ${round(roas, 2)}x against a break-even of ${round(breakEven, 2)}x.`,
  });
}

export function dataCoveragePart(statement: Statement): HealthPart {
  const coverage = statement.costs.cogs.coverage;
  if (!coverage || coverage.total <= 0) return part('dataCoverage', { leftOut: 'No orders in this period.' });
  const share = (coverage.known / coverage.total) * 100;
  return part('dataCoverage', { score: share, value: round(share), valueLabel: `${round(share)}% of orders have a product cost`, detail: `${coverage.known} of ${coverage.total} orders have a known product cost. Tracking health is not part of this number yet.` });
}

export function deliveryPart(courier: { connected: boolean; delivered: number; returned: number } | null): HealthPart {
  if (!courier || !courier.connected) return part('delivery', { leftOut: 'Connect a courier to include this.' });
  const closed = courier.delivered + courier.returned;
  if (closed < HEALTH_CONFIG.minClosedParcels) return part('delivery', { leftOut: `Fewer than ${HEALTH_CONFIG.minClosedParcels} parcels have closed in this period.` });
  const rate = courier.delivered / closed;
  return part('delivery', { score: ((rate - HEALTH_CONFIG.deliveryFloor) / (HEALTH_CONFIG.deliveryCeiling - HEALTH_CONFIG.deliveryFloor)) * 100, value: round(rate * 100), valueLabel: `${round(rate * 100)}% delivered`, detail: `${courier.delivered} delivered and ${courier.returned} came back out of ${closed} closed parcels.` });
}

export function cashPart(input: { courierConnected: boolean; collected: number | null; onTheRoad: number | null }): HealthPart {
  if (!input.courierConnected) return part('cash', { leftOut: 'Connect a courier to include this.' });
  if (input.collected === null || input.onTheRoad === null) return part('cash', { leftOut: 'Some open parcels have no cash amount, so cash on the road is Unknown.' });
  const total = input.collected + input.onTheRoad;
  if (total <= 0) return part('cash', { leftOut: 'No cash on delivery collected or on the road.' });
  const share = (input.collected / total) * 100;
  return part('cash', { score: share, value: round(share), valueLabel: `${round(share)}% of cash on delivery is collected`, detail: `Collected ${round(input.collected, 0)} against ${round(input.onTheRoad, 0)} still on the road.` });
}

export function healthScore(parts: HealthPart[]) {
  const counted = parts.filter((p) => p.score !== null);
  const weight = counted.reduce((s, p) => s + p.weight, 0);
  const score = counted.length >= 2 && weight > 0 ? Math.round(counted.reduce((s, p) => s + p.weight * (p.score as number), 0) / weight) : null;
  const weakest = counted.length ? [...counted].sort((a, b) => (a.score as number) - (b.score as number))[0]! : null;
  return {
    score,
    basedOn: { parts: counted.length, of: parts.length, label: score === null ? 'Not enough data to score yet' : `Based on ${counted.length} of ${parts.length} parts` },
    weakestPart: score === null || !weakest ? null : weakest.key,
    parts,
  };
}

export type GroupKey = 'profitability' | 'ads' | 'operations';
const GROUPS: Array<{ key: GroupKey; label: string; parts: PartKey[] }> = [
  { key: 'profitability', label: 'Profitability', parts: ['margin'] },
  { key: 'ads', label: 'Ads', parts: ['adEfficiency'] },
  { key: 'operations', label: 'Operations', parts: ['cash', 'delivery', 'dataCoverage'] },
];

/** The five parts rolled into three groups, each a weighted mean of the parts that count. A group with no counted part is null, never 0. */
export function healthGroups(parts: HealthPart[]) {
  return GROUPS.map((g) => {
    const counted = parts.filter((p) => g.parts.includes(p.key) && p.score !== null);
    const weight = counted.reduce((s, p) => s + p.weight, 0);
    return { key: g.key, label: g.label, score: weight > 0 ? Math.round(counted.reduce((s, p) => s + p.weight * (p.score as number), 0) / weight) : null };
  });
}

/** The best and the weakest counted part, with the number behind each, for the "Strongest" and "Main risk" rows. */
export function strongestAndRisk(parts: HealthPart[]) {
  const counted = parts.filter((p) => p.score !== null).sort((a, b) => (b.score as number) - (a.score as number));
  const view = (p: HealthPart | undefined) => (p ? { key: p.key, label: p.label, score: p.score, display: p.valueLabel } : null);
  return counted.length >= 2 ? { strongest: view(counted[0]), mainRisk: view(counted[counted.length - 1]) } : { strongest: null, mainRisk: null };
}

/** A plain label from the score and its change over the previous 30 days. Null when there is no score. */
export function healthLabel(score: number | null, delta: number | null): string | null {
  if (score === null) return null;
  if (delta !== null && delta >= 5) return 'Growing strong';
  if (delta !== null && delta <= -5) return 'Slipping';
  return score >= 75 ? 'Healthy' : score >= 50 ? 'Steady' : 'Needs attention';
}

/** Change against the previous 30 days on the parts that are kept per period (margin, ad efficiency, data coverage), so both sides count the same parts. */
export function healthDelta(current: Statement, previous: Statement | null, target: number | null): number | null {
  if (!previous) return null;
  const score = (s: Statement) => healthScore([marginPart(s, target), adEfficiencyPart(s), dataCoveragePart(s)]).score;
  const now = score(current);
  const before = score(previous);
  return now === null || before === null ? null : now - before;
}
