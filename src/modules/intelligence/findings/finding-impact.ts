import type { Finding, FindingArea } from './finding.types.js';

/**
 * What the amounts of the findings mean, and what they add up to (docs/FINDINGS.md). Pure: no reads, no clock.
 *
 * A rule states its amount for its own span: a week for most, the days until a reorder could arrive for stock. The screen used to add
 * them as they are and call it a month. Here each amount says what it is, and the total is one span: the next 30 days.
 */
export const IMPACT_DAYS = 30;

/**
 * EVERY_WEEK: goes on each week until it is dealt with.
 * ONE_TIME: is lost once, over the days the finding looks ahead.
 * TARGET_GAP: the distance to a target of the merchant, or a store-wide view. The causes are findings of their own.
 * CASH: money to pay or tied up in stock. Not a loss.
 */
export type ImpactKind = 'EVERY_WEEK' | 'ONE_TIME' | 'TARGET_GAP' | 'CASH';

const KIND: Readonly<Record<string, ImpactKind>> = {
  inventory_sold_out: 'ONE_TIME',
  inventory_stockout_before_restock: 'ONE_TIME',
  inventory_reorder_now: 'ONE_TIME',
  inventory_ads_on_low_stock: 'ONE_TIME',
  stock_ads_run_out_before_restock: 'ONE_TIME',
  stock_ads_scale_blocked: 'ONE_TIME',
  customers_campaign_low_retention: 'ONE_TIME',
  money_margin_below_target: 'TARGET_GAP',
  money_month_behind_target: 'TARGET_GAP',
  money_cost_per_order_above_target: 'TARGET_GAP',
  // A whole cost line that grew. The campaigns, parcels and products behind it are findings of their own.
  money_cost_outgrowing_revenue: 'TARGET_GAP',
  // The share of all sales that is refunded, in sales and not in profit. The products behind it are findings of their own.
  refund_rate_deterioration: 'TARGET_GAP',
  inventory_slow_moving_value: 'CASH',
  stock_ads_overstock_push: 'CASH',
  expense_payment_late: 'CASH',
  purchase_payment_due: 'CASH',
  cash_runs_low: 'CASH',
};

export const impactKind = (ruleId: string): ImpactKind => KIND[ruleId] ?? 'EVERY_WEEK';

/**
 * Rules that price the same money from two sides. Ads that send shoppers to an empty shelf and the sales that shelf misses are one
 * loss: with the stock there, both are gone. Of each line only the side with the larger total counts.
 */
const SAME_MONEY: ReadonlyArray<ReadonlyArray<readonly string[]>> = [
  [['inventory_sold_out', 'inventory_stockout_before_restock', 'inventory_reorder_now'], ['inventory_ads_on_low_stock'], ['stock_ads_run_out_before_restock']],
  [['margin_discount_below_break_even'], ['discount_dependency_deterioration']],
  [['product_sold_at_loss'], ['price_change_worse']],
  [['storefront_checkout_dropoff_spike'], ['funnel_first_broken_stage', 'funnel_ad_healthy_checkout_broken']],
];

export type NotCountedReason = 'SAME_MONEY' | 'TARGET_GAP' | 'CASH' | 'NO_AMOUNT' | 'OTHER_CURRENCY';
type Priced = Pick<Finding, 'id' | 'ruleId' | 'area' | 'subject' | 'impact' | 'decision'>;
type Range = { low: number; expected: number; high: number };

/** Older stored findings have no range of their own; the decision has it when it was kept. */
function rangeOf(finding: Priced): (Range & { horizonDays: number | null }) | null {
  const { amount } = finding.impact;
  if (amount === null || finding.impact.state === 'UNKNOWN') return null;
  const stake = finding.decision?.moneyAtStake;
  return {
    low: finding.impact.low ?? stake?.low ?? amount,
    expected: amount,
    high: finding.impact.high ?? stake?.high ?? amount,
    horizonDays: finding.impact.horizonDays ?? stake?.horizonDays ?? null,
  };
}

/** What an amount becomes over the next 30 days. Null when its span is not known, so it is never guessed to be a month. */
function overThirtyDays(finding: Priced): Range | null {
  const range = rangeOf(finding);
  if (!range || !range.horizonDays) return null;
  const factor = impactKind(finding.ruleId) === 'EVERY_WEEK' ? IMPACT_DAYS / range.horizonDays : Math.min(1, IMPACT_DAYS / range.horizonDays);
  return { low: range.low * factor, expected: range.expected * factor, high: range.high * factor };
}

const PERIOD: Readonly<Record<number, string>> = { 7: 'a week', 30: 'a month' };

export interface FindingImpactView {
  kind: ImpactKind | null;
  /** The words after the amount: "a week", "once, over the next 14 days", "cash, not a loss". Null without an amount. */
  period: string | null;
}
export function impactView(finding: Priced): FindingImpactView {
  const range = rangeOf(finding);
  if (!range) return { kind: null, period: null };
  const kind = impactKind(finding.ruleId);
  const days = range.horizonDays;
  const period =
    kind === 'CASH' ? 'cash, not a loss'
    : !days ? null
    : kind === 'EVERY_WEEK' || (kind === 'TARGET_GAP' && days === 7) ? (PERIOD[days] ?? `every ${days} days`)
    : kind === 'TARGET_GAP' ? `by the end of the month`
    : `once, over the next ${days} days`;
  return { kind, period };
}

export interface ImpactSummary {
  days: number;
  currency: string;
  /** What the counted findings are worth over the next 30 days if all are dealt with. All three null when none has an amount. */
  low: number | null;
  expected: number | null;
  high: number | null;
  /** Findings in the total. */
  counted: number;
  byArea: Array<{ area: FindingArea; expected: number; counted: number }>;
  /** Findings with an amount that is not in the total, and those with none, by reason. */
  notCounted: Array<{ reason: NotCountedReason; count: number }>;
  /** How it is worked out, in a sentence or two a merchant can follow. */
  basis: string;
}

const round = (value: number) => Math.round(value * 100) / 100;

export function summariseImpact(findings: readonly Priced[], currency: string): ImpactSummary {
  const reasons = new Map<NotCountedReason, number>();
  const leaveOut = (reason: NotCountedReason) => reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  type Entry = { finding: Priced; range: Range };
  let entries: Entry[] = [];
  for (const finding of findings) {
    const kind = impactKind(finding.ruleId);
    const range = overThirtyDays(finding);
    if (!range) leaveOut('NO_AMOUNT');
    else if (finding.impact.currency !== null && finding.impact.currency !== currency) leaveOut('OTHER_CURRENCY');
    else if (kind === 'TARGET_GAP' || kind === 'CASH') leaveOut(kind);
    else entries.push({ finding, range });
  }
  const total = (list: readonly Entry[]) => list.reduce((sum, e) => sum + e.range.expected, 0);
  const keepOnly = (out: ReadonlySet<Entry>) => {
    for (const _ of out) leaveOut('SAME_MONEY');
    entries = entries.filter((e) => !out.has(e));
  };
  for (const sides of SAME_MONEY) {
    const found = sides.map((rules) => entries.filter((e) => rules.includes(e.finding.ruleId))).filter((list) => list.length > 0);
    if (found.length < 2) continue;
    const [, ...smaller] = found.sort((a, b) => total(b) - total(a));
    keepOnly(new Set(smaller.flat()));
  }
  // One campaign, product or variant can have two findings. Its money is there once: the larger one counts.
  const largest = new Map<string, Entry>();
  const double = new Set<Entry>();
  for (const entry of entries) {
    const { type, id } = entry.finding.subject;
    if (id === null) continue;
    const key = `${type}:${id}`;
    const other = largest.get(key);
    if (!other) largest.set(key, entry);
    else if (entry.range.expected > other.range.expected) {
      double.add(other);
      largest.set(key, entry);
    } else double.add(entry);
  }
  keepOnly(double);

  const byArea = new Map<FindingArea, { expected: number; counted: number }>();
  for (const { finding, range } of entries) {
    const area = byArea.get(finding.area) ?? { expected: 0, counted: 0 };
    byArea.set(finding.area, { expected: area.expected + range.expected, counted: area.counted + 1 });
  }
  const sum = (key: keyof Range) => (entries.length === 0 ? null : round(entries.reduce((s, e) => s + e.range[key], 0)));
  return {
    days: IMPACT_DAYS,
    currency,
    low: sum('low'),
    expected: sum('expected'),
    high: sum('high'),
    counted: entries.length,
    byArea: [...byArea].map(([area, v]) => ({ area, expected: round(v.expected), counted: v.counted })).sort((a, b) => b.expected - a.expected),
    notCounted: [...reasons].map(([reason, count]) => ({ reason, count })),
    basis: `Worked out from your own sales, ads, costs and stock of the last weeks, as if they go on the same way for the next ${IMPACT_DAYS} days. It is an estimate, not a promise. What comes back every week counts for ${IMPACT_DAYS} days, and what is lost once counts once.`,
  };
}
