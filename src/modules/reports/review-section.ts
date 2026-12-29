import type { Metric } from '../analytics-core/index.js';

/**
 * The "review" section of the weekly and monthly business review (the stored snapshot the review email and PDF are made from).
 * It only composes reads that already exist (the overview with its own comparison period, the product list with its advice,
 * the Brain goals, the courier outcomes). Nothing here recalculates money. A figure that cannot be read is null with a reason,
 * never 0, and a part that cannot be read says why instead of being left out.
 */
export interface ReviewMetric {
  key: string;
  label: string;
  value: number | null;
  previous: number | null;
  changePct: number | null;
  /** UP means a rise is good news (revenue); DOWN means a fall is good news (refunds, ad spend). */
  goodWhen: 'UP' | 'DOWN' | 'NONE';
  state: string;
  unit: 'MONEY' | 'COUNT' | 'RATIO';
}
export interface ReviewProduct {
  title: string | null;
  unitsSold: number | null;
  netRevenue: number | null;
  marginPct: number | null;
  changePct: number | null;
}
export interface ReviewWatch {
  title: string | null;
  issue: 'OUT_OF_STOCK' | 'LOW_STOCK' | 'HIGH_RETURNS' | 'STALLED' | 'LOSING_MONEY';
  detail: string;
}
export type ReviewPart<T> = { available: true; data: T } | { available: false; reason: string };

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const round = (value: number | null, digits = 2) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);
const times100 = (value: number | null) => (value === null ? null : value * 100);
type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const METRICS: Array<{ key: string; label: string; unit: ReviewMetric['unit'] }> = [
  { key: 'revenue', label: 'Sales', unit: 'MONEY' },
  { key: 'orders', label: 'Orders', unit: 'COUNT' },
  { key: 'aov', label: 'Average order value', unit: 'MONEY' },
  { key: 'refunds', label: 'Refunds', unit: 'MONEY' },
  { key: 'adSpend', label: 'Ad spend', unit: 'MONEY' },
  { key: 'blendedRoas', label: 'Return on ad spend', unit: 'RATIO' },
  { key: 'contributionAfterAds', label: 'Contribution after ads', unit: 'MONEY' },
];

/** Pure: the overview's metric map into the rows of the review. */
export function reviewMetrics(metrics: Partial<Record<string, Pick<Metric, 'value' | 'state' | 'previous' | 'change' | 'goodWhen'>>>): ReviewMetric[] {
  return METRICS.map(({ key, label, unit }) => {
    const metric = metrics[key];
    return {
      key, label, unit,
      goodWhen: metric?.goodWhen === 'up' ? 'UP' : metric?.goodWhen === 'down' ? 'DOWN' : 'NONE',
      value: metric && metric.state !== 'UNKNOWN' ? round(metric.value) : null,
      previous: round(metric?.previous ?? null),
      // From 0 to 0 is no change; from 0 to something has no percent.
      changePct: metric?.value === 0 && metric.previous === 0 ? 0 : round(metric?.change?.percent ?? null, 1),
      state: metric?.state ?? 'UNKNOWN',
    };
  });
}

/** Pure: best sellers and the products that need a decision, from the product list. With sales counted on delivery the money is that of delivered orders, so the units are too. */
export function reviewProducts(items: Raw[], delivered = false): { top: ReviewProduct[]; watch: ReviewWatch[] } {
  const top = items.slice(0, 5).map((row) => ({
    title: row.product?.title ?? null,
    unitsSold: num(delivered ? row.current?.netUnits : row.current?.soldUnits),
    netRevenue: round(num(row.current?.netProductRevenue)),
    marginPct: round(num(row.current?.marginPct), 1),
    // The product list gives its changes as a share of 1.
    changePct: round(times100(num(row.change?.netProductRevenue)), 1),
  }));
  const watch: ReviewWatch[] = [];
  for (const row of items) {
    const title = row.product?.title ?? null;
    const contribution = num(row.current?.contributionBeforeAds);
    if (row.advice === 'RESTOCK') watch.push({ title, issue: 'OUT_OF_STOCK', detail: 'Out of stock while it was selling.' });
    else if (row.advice === 'RESTOCK_SOON') {
      const cover = num(row.stock?.daysOfCover);
      watch.push({ title, issue: 'LOW_STOCK', detail: cover === null ? 'Stock is low at the current pace.' : cover < 1 ? 'Less than a day of stock left at the current pace.' : `About ${Math.round(cover)} ${Math.round(cover) === 1 ? 'day' : 'days'} of stock left at the current pace.` });
    } else if (contribution !== null && contribution < 0) watch.push({ title, issue: 'LOSING_MONEY', detail: 'Contribution before ads is negative.' });
    else if (row.advice === 'CHECK_RETURNS') watch.push({ title, issue: 'HIGH_RETURNS', detail: 'Return rate is well above the store’s own.' });
    else if (row.advice === 'REVIEW_STALLED') watch.push({ title, issue: 'STALLED', detail: 'Sold in the period before, nothing in this one.' });
  }
  return { top, watch: watch.slice(0, 8) };
}

/** Pure: how the period stands against the goals the merchant set in the Brain. A goal that is not set stays null. */
export function reviewGoals(input: { targetRoas: number | null; monthlyRevenueTarget: number | null; roas: number | null; revenue: number | null; days: number; frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY' }) {
  const roasMet = input.targetRoas === null || input.roas === null ? null : input.roas >= input.targetRoas;
  const revenueShare = input.monthlyRevenueTarget === null || input.revenue === null || input.monthlyRevenueTarget <= 0 ? null : round((input.revenue / input.monthlyRevenueTarget) * 100, 1);
  return {
    targetRoas: input.targetRoas,
    roas: input.roas,
    roasMet,
    monthlyRevenueTarget: input.monthlyRevenueTarget,
    /** Only for a monthly review: sales as a share of the monthly target. A week is not compared with a monthly target. */
    revenueShareOfMonthlyTargetPct: input.frequency === 'MONTHLY' ? revenueShare : null,
    revenueTargetNote: input.frequency === 'MONTHLY' ? null : 'The revenue target is monthly; it is compared in the monthly review.',
  };
}

const PERIOD_NAME = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month' } as const;
/** Pure: the period before, and whether the store's orders cover all of it. A period with only its last days on record is no fair comparison: every number would seem to have jumped. */
export function reviewComparison(before: { from: string; to: string }, firstOrderDay: string | null, frequency: keyof typeof PERIOD_NAME, orders: { current: number; previous: number } | null = null) {
  const whole = firstOrderDay !== null && firstOrderDay <= before.from;
  const name = PERIOD_NAME[frequency];
  // Against a handful of orders everything is up by thousands of percent, which tells nothing.
  if (whole && orders && orders.previous * 10 < orders.current)
    return { ...before, complete: false, note: `Nothing is compared with the ${name} before. It had ${orders.previous === 0 ? 'no orders' : orders.previous === 1 ? 'only 1 order' : `only ${orders.previous} orders`}.` };
  const complete = whole;
  const note = complete ? null : `Nothing is compared with the ${name} before. ${firstOrderDay === null || firstOrderDay > before.to ? `Metrico has no orders from it.` : `The first order Metrico has is from ${firstOrderDay}, so that ${name} is not whole.`}`;
  return { ...before, complete, note };
}

/** A line without its comparison when the period before is not whole. */
export const reviewCompared = (comparison: { complete: boolean }) => <T extends { previous: number | null; changePct: number | null }>(line: T): T => (comparison.complete ? line : { ...line, previous: null, changePct: null });

/** Pure: what became of the orders placed in the period, in one line. Orders still on their way are said, never counted as delivered or returned. */
export function reviewDelivery(outcomes: { orders: number; final: number; delivered: number; returnedToOrigin: number; returnedAfterDelivery: number; averageDeliveryDays: { state: string; value?: number | null } }): string | null {
  const { orders, final, delivered, returnedToOrigin, returnedAfterDelivery } = outcomes;
  if (orders === 0) return 'No orders were placed in this period.';
  const waiting = orders - final;
  const share = (count: number) => (final === 0 ? '' : ` (${Math.round((count / final) * 100)}%)`);
  const days = outcomes.averageDeliveryDays.state === 'AVAILABLE' ? outcomes.averageDeliveryDays.value : null;
  return [
    final === 0
      ? `None of the ${orders} orders placed has a final result yet.`
      : `Of ${final} ${final === 1 ? 'order' : 'orders'} with a final result, ${delivered}${share(delivered)} ${delivered === 1 ? 'was' : 'were'} delivered and kept, ${returnedToOrigin}${share(returnedToOrigin)} came back undelivered${returnedAfterDelivery > 0 ? ` and ${returnedAfterDelivery}${share(returnedAfterDelivery)} came back after delivery` : ''}.`,
    final > 0 && waiting > 0 ? `${waiting} more ${waiting === 1 ? 'has' : 'have'} no final result yet.` : null,
    typeof days === 'number' ? `A delivery took ${Math.round(days * 10) / 10} days on average.` : null,
  ].filter(Boolean).join(' ');
}

export interface ReviewMemoryItem {
  title: string;
  kind: 'DECISION' | 'OUTCOME';
  on: string | null;
}
/** Pure: the decisions and results the merchant recorded in the period, and decisions whose follow-up date has come. */
export function reviewDecisions(items: Raw[], range: { from: string; to: string }) {
  const inPeriod = (day: unknown) => typeof day === 'string' && day >= range.from && day <= range.to;
  const recorded: ReviewMemoryItem[] = items
    .filter((item) => (item.kind === 'DECISION' || item.kind === 'OUTCOME') && !item.archived && inPeriod(item.occurredOn))
    .slice(0, 10)
    .map((item) => ({ title: String(item.title), kind: item.kind, on: item.occurredOn ?? null }));
  const followUpsDue = items
    .filter((item) => item.kind === 'DECISION' && !item.archived && typeof item.followUpOn === 'string' && item.followUpOn <= range.to)
    .slice(0, 10)
    .map((item) => ({ title: String(item.title), decidedOn: item.occurredOn ?? null, followUpOn: item.followUpOn as string }));
  return { recorded, followUpsDue };
}

const pct = (value: number) => `${value > 0 ? '+' : ''}${Math.round(value * 10) / 10}%`;
/**
 * Pure: plain-language lines saying what moved the headline, from the measured changes only. It states differences, never a
 * cause it cannot prove, and says nothing about a number that is unknown or has no comparison.
 */
export function reviewDrivers(headline: ReviewMetric[]): string[] {
  const by = Object.fromEntries(headline.map((m) => [m.key, m]));
  const lines: string[] = [];
  const sales = by.revenue;
  if (sales?.changePct !== null && sales?.changePct !== undefined && sales.changePct !== 0) {
    const parts: string[] = [];
    if (by.orders?.changePct !== null && by.orders?.changePct !== undefined) parts.push(`orders ${pct(by.orders.changePct)}`);
    if (by.aov?.changePct !== null && by.aov?.changePct !== undefined) parts.push(`average order value ${pct(by.aov.changePct)}`);
    lines.push(`Sales ${sales.changePct > 0 ? 'rose' : 'fell'} ${pct(Math.abs(sales.changePct)).replace('+', '')}${parts.length ? `: ${parts.join(', ')}.` : '.'}`);
  }
  const spend = by.adSpend;
  const roas = by.blendedRoas;
  if (spend?.changePct !== null && spend?.changePct !== undefined && spend.changePct !== 0) {
    lines.push(`Ad spend ${spend.changePct > 0 ? 'rose' : 'fell'} ${pct(Math.abs(spend.changePct)).replace('+', '')}${roas?.changePct !== null && roas?.changePct !== undefined ? `, return on ad spend ${pct(roas.changePct)}.` : '.'}`);
  }
  const refunds = by.refunds;
  if (refunds?.changePct !== null && refunds?.changePct !== undefined && Math.abs(refunds.changePct) >= 25) {
    lines.push(`Refunds ${refunds.changePct > 0 ? 'rose' : 'fell'} ${pct(Math.abs(refunds.changePct)).replace('+', '')}.`);
  }
  return lines;
}

export interface ReviewProfitLine {
  key: string;
  label: string;
  /** Null when an input is missing. The words of a cost say "less", so a cost is a positive number. */
  value: number | null;
  previous: number | null;
  changePct: number | null;
  goodWhen: 'UP' | 'DOWN';
}
export interface ReviewProfit {
  comparedWith: { from: string; to: string };
  lines: ReviewProfitLine[];
  netProfit: ReviewProfitLine;
  /** Net profit as a share of net sales. */
  marginPct: number | null;
  /** How sales are counted, and what is still on its way. */
  notes: string[];
}

const PROFIT_LINES: Array<{ key: string; label: string; goodWhen: 'UP' | 'DOWN'; pick: (t: Raw) => Raw | undefined }> = [
  { key: 'netRevenue', label: 'Net sales', goodWhen: 'UP', pick: (t) => t.revenue?.netRevenue },
  { key: 'shippingCharged', label: 'Shipping customers paid', goodWhen: 'UP', pick: (t) => t.revenue?.shippingCharged },
  { key: 'cogs', label: 'Less product cost', goodWhen: 'DOWN', pick: (t) => t.costs?.cogs },
  { key: 'shippingCost', label: 'Less shipping cost', goodWhen: 'DOWN', pick: (t) => t.costs?.shippingCost },
  { key: 'paymentFees', label: 'Less payment fees', goodWhen: 'DOWN', pick: (t) => t.costs?.paymentFees },
  { key: 'returnLoss', label: 'Less return losses', goodWhen: 'DOWN', pick: (t) => t.costs?.returnLoss },
  { key: 'otherCosts', label: 'Less other order costs', goodWhen: 'DOWN', pick: (t) => t.costs?.otherCosts },
  { key: 'adSpend', label: 'Less ad spend', goodWhen: 'DOWN', pick: (t) => t.adSpend },
  { key: 'adVat', label: 'Less VAT on ad bills', goodWhen: 'DOWN', pick: (t) => t.adVat },
  { key: 'fixedCosts', label: 'Less salaries, rent and other fixed costs', goodWhen: 'DOWN', pick: (t) => t.fixedCosts },
  { key: 'oneOffExpenses', label: 'Less one-off expenses', goodWhen: 'DOWN', pick: (t) => t.oneOffExpenses },
];
const changePctOf = (value: number | null, previous: number | null) => (value === null || previous === null ? null : previous === 0 ? (value === 0 ? 0 : null) : round(((value - previous) / Math.abs(previous)) * 100, 1));

/** Pure: the money statement of the period (the Money page's own answer) as the lines of the review. A cost that is 0 in both periods is left out; an unknown one stays. */
export function reviewProfit(current: Raw, previous: Raw): ReviewProfit {
  const line = ({ key, label, goodWhen, pick }: (typeof PROFIT_LINES)[number]): ReviewProfitLine => {
    const value = round(num(pick(current.total)?.amount));
    const before = round(num(pick(previous.total)?.amount));
    return { key, label, goodWhen, value, previous: before, changePct: changePctOf(value, before) };
  };
  const netProfit = line({ key: 'netProfit', label: 'Net profit', goodWhen: 'UP', pick: (t) => t.netProfit });
  const sales = num(current.total?.revenue?.netRevenue?.amount);
  const pending = (current.revenueBasis?.pendingDelivery ?? null) as Raw | null;
  const notes: string[] = [];
  if (pending) notes.push(`Sales are counted when they are delivered.${num(pending.orders) ? ` ${pending.orders} ${pending.orders === 1 ? 'order is' : 'orders are'} still on the way and not counted yet.` : ''}`);
  return {
    comparedWith: { from: previous.range.from, to: previous.range.to },
    // Only a business that pays VAT on its ads and does not get it back has that line.
    lines: PROFIT_LINES.filter(({ key, pick }) => key !== 'adVat' || pick(current.total) || pick(previous.total)).map(line).filter((l) => l.key === 'netRevenue' || l.value !== 0 || (l.previous !== 0 && l.previous !== null)),
    netProfit,
    marginPct: netProfit.value === null || sales === null || sales <= 0 ? null : round((netProfit.value / sales) * 100, 1),
    notes,
  };
}

export interface ReviewAction {
  findingId: string;
  title: string;
  subject: string | null;
  /** What to do, in the Advisor's own words. */
  action: string;
  why: string;
  /** What it is worth, only when the rule could work it out in full. */
  atStake: { amount: number; currency: string; days: number | null } | null;
}
/** Pure: the first items of the Advisor's list, as it stands when the report is made. */
export function reviewActions(items: Raw[]): ReviewAction[] {
  return items.map(({ finding }) => {
    const money = finding.decision?.moneyAtStake;
    const amount = num(money?.expected);
    return {
      findingId: String(finding.id),
      title: String(finding.title),
      subject: finding.subject?.name ?? null,
      action: String(finding.suggestion ?? finding.nextCheck),
      why: String(finding.why),
      atStake: money?.state === 'KNOWN' && amount !== null && amount > 0 && typeof money.currency === 'string' ? { amount, currency: money.currency, days: num(money.horizonDays) } : null,
    };
  });
}
