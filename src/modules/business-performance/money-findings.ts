/**
 * Money findings (AHM-185, 04.7). Pure: the Money in & out statement and the merchant goals go in, rule drafts come out.
 *
 * Every rule reads the canonical statement lines and nothing else, so a finding can never disagree with the Money screen.
 * A rule fires only on numbers that are KNOWN. A missing number never becomes a guessed profit: it leaves the margin and
 * growth rules silent and is raised instead by the cost-coverage and payment-fee rules.
 *
 * Margin means net profit margin: net profit divided by (net revenue + shipping charged). That is the statement's own
 * revenue base, so the percentage can be checked against the Money screen by hand.
 */
import { moneyRange, unknownMoney, type DecisionDraft, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import type { Line, Statement } from './money-statement.js';

export const MONEY_RULE_VERSION = '1';
export const MIN_ORDERS = 10;
const MIN_LOSS_SHARE = 0.01;
const SHIPPING_LOSS_RISE = 0.2;
const COST_GROWTH_GAP = 0.15;
const COST_GROWTH_MIN = 0.1;
const FEES_UNKNOWN_SHARE = 0.1;
const COGS_COVERAGE_MIN = 0.8;

export type MoneyCourierMode = 'NO_COURIER' | 'COURIER_CONFIRMED' | 'COURIER_CONNECTED_OUTCOMES_PENDING';

export interface MoneyFindingInput {
  currency: string;
  range: { from: string; to: string };
  total: Statement;
  /** The previous period of the same length. Null when it was not read. */
  comparison: { range: { from: string; to: string }; total: Statement } | null;
  /** Full weeks before the end of the period, oldest first, for the history rules. Empty when they were not read. */
  history?: Array<{ from: string; to: string; statement: Statement }>;
  courierMode: MoneyCourierMode;
  /** Orders counted in the period (excluded orders are not in it). */
  orders: number;
  goals: { targetMarginPercent: number | null; targetCostPerOrder?: number | null };
  /** The running campaigns that return the least, worst first, as their platform reports it. Left out when they were not read. */
  weakestCampaigns?: Array<{ name: string; platform: string; spend: number; roas: number }>;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const day = (date: string, end = false) => new Date(`${date}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
const known = (line: Line) => (line.state === 'KNOWN' && line.amount !== null ? line.amount : null);
const revenueBase = (s: Statement) => {
  const net = known(s.revenue.netRevenue);
  const shipping = known(s.revenue.shippingCharged);
  return net === null || shipping === null ? null : net + shipping;
};
const ratioKnown = (line: Line) => (line.coverage && line.coverage.total > 0 ? line.coverage.known / line.coverage.total : null);

/** Fewer orders than this and one of them moves the cost per order too much. */
const MIN_ORDERS_FOR_COST_PER_ORDER = 20;
/** How far above the target the cost per order must be, so a normal week does not raise it. */
const COST_PER_ORDER_TOLERANCE = 0.1;
const DAY_MS = 86_400_000;
/** Days in an inclusive date range. */
const spanDays = (range: { from: string; to: string }) => Math.max(1, Math.round((Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / DAY_MS) + 1);
/** A period total as a weekly figure at the same pace. */
const perWeek = (amount: number, days: number) => Math.round((amount * 7) / days);
const money = (value: number, currency: string) => `${Math.round(value).toLocaleString('en-US')} ${currency}`;

/** A weekly amount worked out straight from the Money statement, so it is a single known figure (low = expected = high). */
function weeklyAmount(amount: number, currency: string, basis: string): NonNullable<DecisionDraft['moneyAtStake']> {
  return moneyRange({ low: amount, expected: amount, high: amount, currency, horizonDays: 7, basis });
}

/** The cost line that takes the biggest share of net revenue, or the one that grew most against the previous period. */
function biggestCostLine(current: Statement, previous: Statement | null): { key: string; label: string; share: number; previousShare: number | null } | null {
  const revenue = known(current.revenue.netRevenue);
  if (revenue === null || revenue <= 0) return null;
  const previousRevenue = previous ? known(previous.revenue.netRevenue) : null;
  const rows = COST_CATEGORIES.flatMap((category) => {
    const cost = known(category.pick(current));
    if (cost === null) return [];
    const before = previous && previousRevenue !== null && previousRevenue > 0 ? known(category.pick(previous)) : null;
    return [{ key: category.key, label: category.label, share: cost / revenue, previousShare: before === null ? null : before / previousRevenue! }];
  });
  if (rows.length === 0) return null;
  const moved = rows.filter((r) => r.previousShare !== null).sort((a, b) => b.share - b.previousShare! - (a.share - a.previousShare!));
  return moved[0] && moved[0].share - moved[0].previousShare! > 0 ? moved[0] : rows.sort((a, b) => b.share - a.share)[0]!;
}

const COST_CATEGORIES: Array<{ key: string; label: string; pick: (s: Statement) => Line }> = [
  { key: 'cogs', label: 'Product cost (COGS)', pick: (s) => s.costs.cogs },
  { key: 'shippingCost', label: 'Shipping cost', pick: (s) => s.costs.shippingCost },
  { key: 'paymentFees', label: 'Payment fees', pick: (s) => s.costs.paymentFees },
  { key: 'adSpend', label: 'Ad spend', pick: (s) => s.adSpend },
];

export function moneyFindingDrafts(input: MoneyFindingInput): RecommendationDraft[] {
  if (input.orders < MIN_ORDERS) return [];
  const drafts: RecommendationDraft[] = [];
  const limitations: RecommendationLimitation[] =
    input.courierMode === 'COURIER_CONNECTED_OUTCOMES_PENDING'
      ? [{ code: 'COURIER_OUTCOMES_PENDING', message: 'Courier-confirmed outcomes do not feed these numbers, so revenue is assumed at order creation.' }]
      : [];
  const base = {
    ruleVersion: MONEY_RULE_VERSION,
    category: 'COMMERCE_HEALTH' as const,
    entityType: 'STORE' as const,
    entityId: null,
    attributionPrecision: 'STORE' as const,
    observationStart: day(input.range.from),
    observationEnd: day(input.range.to, true),
    comparisonStart: input.comparison ? day(input.comparison.range.from) : null,
    comparisonEnd: input.comparison ? day(input.comparison.range.to, true) : null,
  };
  const s = input.total;
  const revBase = revenueBase(s);

  // 1. Net margin below the merchant's target.
  const target = input.goals.targetMarginPercent;
  const profit = known(s.netProfit);
  if (target !== null && profit !== null && revBase !== null && revBase > 0) {
    const margin = (profit / revBase) * 100;
    if (margin < target) {
      const gap = target - margin;
      drafts.push({
        ...base,
        ruleId: 'money_margin_below_target',
        externalEntityId: null,
        severity: margin < 0 || gap >= 20 ? 'HIGH' : gap >= 10 ? 'MEDIUM' : 'LOW',
        title: 'Net margin is below your target',
        summary: `Net margin is ${round(margin, 1)}% against your target of ${target}%.`,
        suggestedAction: (() => {
          const line = biggestCostLine(s, input.comparison?.total ?? null);
          return `${line ? `Bring ${line.label.toLowerCase()} down: it takes ${Math.round(line.share * 100)}% of net revenue${line.previousShare !== null ? `, up from ${Math.round(line.previousShare * 100)}%` : ''}. ` : ''}Closing the ${round(gap, 1)}-point gap to your ${target}% target is worth about ${money(((gap / 100) * revBase * 7) / spanDays(input.range), input.currency)} a week.`;
        })(),
        decision: (() => {
          const line = biggestCostLine(s, input.comparison?.total ?? null);
          const weekly = perWeek((gap / 100) * revBase, spanDays(input.range));
          return {
            action: 'CUT',
            target: line ? { type: 'COST_LINE', id: line.key, name: line.label } : { type: 'STORE', id: null, name: null },
            moneyAtStake: weeklyAmount(weekly, input.currency, `${round(gap, 1)} points between your ${round(margin, 1)}% net margin and your ${target}% target × ${money(revBase, input.currency)} revenue over ${spanDays(input.range)} days, as a week.`),
            because: [{ domain: 'MARGIN', summary: `Net margin is ${round(margin, 1)}% against a ${target}% target.`, evidenceKeys: ['marginPercent', 'targetMarginPercent', 'gapPoints'] }],
            reviewAfterDays: 14,
          } satisfies DecisionDraft;
        })(),
        impactScore: clamp01(gap / Math.max(target, 10)),
        confidenceScore: 0.9,
        urgencyScore: margin < 0 ? 0.9 : 0.5,
        evidenceQuality: 'HIGH',
        limitations,
        evidence: { currency: input.currency, source: 'MONEY_STATEMENT', marginPercent: round(margin, 2), targetMarginPercent: target, gapPoints: round(gap, 2), netProfit: round(profit, 2), revenueBase: round(revBase, 2), orders: input.orders },
      });
    }
  }

  // 1b. Ad spend per order above the merchant's own target.
  const targetCost = input.goals.targetCostPerOrder ?? null;
  const adSpend = known(s.adSpend);
  if (targetCost !== null && targetCost > 0 && adSpend !== null && adSpend > 0 && s.orders >= MIN_ORDERS_FOR_COST_PER_ORDER) {
    const cost = adSpend / s.orders;
    const over = cost / targetCost - 1;
    const weakest = input.weakestCampaigns ?? [];
    const startWith = weakest.length ? ` Start with ${weakest.map((c) => `"${c.name}" (${c.platform} reports ${c.roas > 0 ? `${c.roas} back for each 1 spent, on` : 'no sales from'} ${money(c.spend, input.currency)})`).join(' and ')}.` : '';
    if (over >= COST_PER_ORDER_TOLERANCE) {
      const weekly = perWeek((cost - targetCost) * s.orders, spanDays(input.range));
      drafts.push({
        ...base,
        ruleId: 'money_cost_per_order_above_target',
        externalEntityId: null,
        severity: over >= 0.5 ? 'HIGH' : 'MEDIUM',
        title: 'Ads cost more per order than your target',
        summary: `You spend ${money(cost, input.currency)} on ads for each order, against your target of ${money(targetCost, input.currency)}.`,
        suggestedAction: `Take about ${money(weekly, input.currency)} a week off the campaigns with the lowest return, or win the same orders for less: ${money(cost, input.currency)} an order is ${Math.round(over * 100)}% above your target.${startWith}`,
        decision: {
          action: 'CUT',
          target: { type: 'COST_LINE', id: 'adSpend', name: 'Ad spend' },
          moneyAtStake: weeklyAmount(weekly, input.currency, `(${money(cost, input.currency)} spent per order minus your target of ${money(targetCost, input.currency)}) × ${s.orders} orders over ${spanDays(input.range)} days, as a week.`),
          because: [{ domain: 'ADS', summary: `Ads cost ${money(cost, input.currency)} per order against a target of ${money(targetCost, input.currency)}.`, evidenceKeys: ['adCostPerOrder', 'targetCostPerOrder', 'spend', 'orders'] }],
          reviewAfterDays: 14,
        },
        impactScore: clamp01(0.3 + over / 2),
        confidenceScore: 0.9,
        urgencyScore: 0.5,
        evidenceQuality: 'HIGH',
        limitations,
        evidence: { currency: input.currency, source: 'MONEY_STATEMENT', adCostPerOrder: round(cost, 2), targetCostPerOrder: targetCost, spend: round(adSpend, 2), orders: s.orders },
      });
    }
  }

  // 2. A shipping loss that is rising.
  if (input.comparison) {
    const now = known(s.shippingProfitLoss);
    const before = known(input.comparison.total.shippingProfitLoss);
    if (now !== null && before !== null && revBase !== null && revBase > 0 && now < 0) {
      const loss = -now;
      const previousLoss = Math.max(0, -before);
      const rose = previousLoss === 0 ? loss : loss / previousLoss - 1;
      if (rose >= SHIPPING_LOSS_RISE && loss >= revBase * MIN_LOSS_SHARE) {
        drafts.push({
          ...base,
          ruleId: 'money_shipping_loss_rising',
          externalEntityId: null,
          severity: loss >= revBase * 0.05 ? 'HIGH' : 'MEDIUM',
          title: 'You are losing more on shipping',
          summary: previousLoss === 0 ? 'Shipping now costs you more than customers pay for it. Last period it did not.' : `The shipping loss grew ${Math.round(rose * 100)}% against the previous period.`,
          suggestedAction: `Charge about ${money(loss / Math.max(1, s.orders), input.currency)} more per order for shipping, or renegotiate your courier rate: you lose ${money(loss / Math.max(1, s.orders), input.currency)} on shipping for every order, ${money(perWeek(loss, spanDays(input.range)), input.currency)} a week.`,
          decision: {
            action: 'CUT',
            target: { type: 'COST_LINE', id: 'shippingCost', name: 'Shipping cost' },
            moneyAtStake: weeklyAmount(perWeek(loss, spanDays(input.range)), input.currency, `Shipping cost minus what customers paid for shipping over ${spanDays(input.range)} days (${money(loss, input.currency)}), as a week. Last period the loss was ${money(previousLoss, input.currency)}.`),
            because: [{ domain: 'MARGIN', summary: `Shipping costs ${money(loss, input.currency)} more than customers pay for it this period.`, evidenceKeys: ['shippingLoss', 'previousShippingLoss', 'shippingCharged', 'shippingCost'] }],
            reviewAfterDays: 14,
          },
          impactScore: clamp01(loss / revBase / 0.05),
          confidenceScore: 0.8,
          urgencyScore: 0.5,
          evidenceQuality: 'HIGH',
          limitations,
          evidence: { currency: input.currency, source: 'MONEY_STATEMENT', shippingLoss: round(loss, 2), previousShippingLoss: round(previousLoss, 2), shippingCharged: round(known(s.revenue.shippingCharged) ?? 0, 2), shippingCost: round(known(s.costs.shippingCost) ?? 0, 2), changes: { shippingLoss: previousLoss === 0 ? null : round(rose, 4) } },
        });
      }
    }
  }

  // 3. Payment fees that are not known for part of the orders.
  const feeShare = ratioKnown(s.costs.paymentFees);
  if (s.costs.paymentFees.state !== 'KNOWN' && feeShare !== null && 1 - feeShare >= FEES_UNKNOWN_SHARE) {
    const unknownShare = 1 - feeShare;
    drafts.push({
      ...base,
      ruleId: 'money_payment_fees_unknown',
      externalEntityId: null,
      severity: unknownShare >= 0.5 ? 'HIGH' : 'MEDIUM',
      title: 'Payment fees are unknown for some orders',
      summary: `${Math.round(unknownShare * 100)}% of the payment fees in this period could not be worked out, so profit is shown as unknown.`,
      suggestedAction: `Add a fee rule for each payment gateway your orders use: ${Math.round(unknownShare * 100)}% of this period's fee lines (${(s.costs.paymentFees.coverage?.total ?? 0) - (s.costs.paymentFees.coverage?.known ?? 0)} of ${s.costs.paymentFees.coverage?.total ?? 0}) have no fee, so profit stays unknown.`,
      decision: {
        action: 'FILL_COSTS',
        moneyAtStake: unknownMoney('Profit cannot be worked out until every payment fee is known, so the amount at stake is unknown. Add a fee rule for each gateway.'),
        because: [{ domain: 'MARGIN', summary: `${Math.round(unknownShare * 100)}% of payment fees could not be worked out.`, evidenceKeys: ['unknownShare', 'costCoverage', 'feeLines'] }],
        blockedBy: [{ code: 'PAYMENT_FEES_UNKNOWN', message: 'No fee rule matches these orders.' }],
        reviewAfterDays: 7,
      },
      impactScore: clamp01(unknownShare),
      confidenceScore: 0.9,
      urgencyScore: 0.4,
      evidenceQuality: 'HIGH',
      limitations,
      evidence: { currency: input.currency, source: 'MONEY_STATEMENT', unknownShare: round(unknownShare, 4), costCoverage: round(feeShare, 4), knownFeeCost: round(s.costs.paymentFees.knownAmount, 2), feeLines: s.costs.paymentFees.coverage?.total ?? 0, feeLinesKnown: s.costs.paymentFees.coverage?.known ?? 0 },
    });
  }

  // 4. Low product-cost coverage.
  const cogsCoverage = ratioKnown(s.costs.cogs);
  if (s.costs.cogs.state !== 'KNOWN' && cogsCoverage !== null && cogsCoverage < COGS_COVERAGE_MIN) {
    drafts.push({
      ...base,
      ruleId: 'money_cost_coverage_low',
      externalEntityId: null,
      severity: cogsCoverage < 0.5 ? 'HIGH' : 'MEDIUM',
      title: 'Many products have no cost, so profit is unknown',
      summary: `Only ${Math.round(cogsCoverage * 100)}% of the sold lines have a product cost. Metrico does not guess the rest.`,
      suggestedAction: `Add the product cost for the ${(s.costs.cogs.coverage?.total ?? 0) - (s.costs.cogs.coverage?.known ?? 0)} sold lines that have none (${Math.round((1 - cogsCoverage) * 100)}% of ${s.costs.cogs.coverage?.total ?? 0}), best-selling products first. Until then profit and break-even ROAS stay unknown.`,
      decision: {
        action: 'FILL_COSTS',
        moneyAtStake: unknownMoney('Profit and break-even ROAS cannot be worked out until the product costs are filled in, so the amount at stake is unknown.'),
        because: [{ domain: 'MARGIN', summary: `Only ${Math.round(cogsCoverage * 100)}% of the sold lines have a product cost.`, evidenceKeys: ['costCoverage', 'lines', 'linesWithCost'] }],
        blockedBy: [{ code: 'PRODUCT_COST_MISSING', message: 'Product costs are missing for part of what was sold.' }],
        reviewAfterDays: 7,
      },
      impactScore: clamp01(1 - cogsCoverage),
      confidenceScore: 0.95,
      urgencyScore: 0.5,
      evidenceQuality: 'HIGH',
      limitations,
      evidence: { currency: input.currency, source: 'MONEY_STATEMENT', costCoverage: round(cogsCoverage, 4), lines: s.costs.cogs.coverage?.total ?? 0, linesWithCost: s.costs.cogs.coverage?.known ?? 0, knownProductCost: round(s.costs.cogs.knownAmount, 2) },
    });
  }

  // 5. A cost that grows faster than revenue. One finding per cost line.
  if (input.comparison) {
    const prev = input.comparison.total;
    const revNow = known(s.revenue.netRevenue);
    const revBefore = known(prev.revenue.netRevenue);
    if (revNow !== null && revBefore !== null && revBefore > 0 && revBase !== null && revBase > 0) {
      const revenueGrowth = revNow / revBefore - 1;
      for (const category of COST_CATEGORIES) {
        const cost = known(category.pick(s));
        const before = known(category.pick(prev));
        if (cost === null || before === null || before <= 0) continue;
        const growth = cost / before - 1;
        const gap = growth - revenueGrowth;
        if (growth >= COST_GROWTH_MIN && gap >= COST_GROWTH_GAP && cost - before >= revBase * MIN_LOSS_SHARE) {
          drafts.push({
            ...base,
            ruleId: 'money_cost_outgrowing_revenue',
            externalEntityId: category.key,
            entityName: category.label,
            severity: gap >= 0.4 ? 'HIGH' : 'MEDIUM',
            title: `${category.label} is growing faster than revenue`,
            summary: `${category.label} grew ${Math.round(growth * 100)}% while net revenue ${revenueGrowth >= 0 ? `grew ${Math.round(revenueGrowth * 100)}%` : `fell ${Math.round(-revenueGrowth * 100)}%`}.`,
            suggestedAction: `Bring ${category.label.toLowerCase()} back in line with sales: it grew ${Math.round(growth * 100)}% while revenue moved ${Math.round(revenueGrowth * 100)}%, which costs ${money(perWeek(cost - before * (1 + revenueGrowth), spanDays(input.range)), input.currency)} a week more than it should.`,
            decision: {
              action: 'CUT',
              target: { type: 'COST_LINE', id: category.key, name: category.label },
              moneyAtStake: weeklyAmount(perWeek(cost - before * (1 + revenueGrowth), spanDays(input.range)), input.currency, `${category.label} this period (${money(cost, input.currency)}) minus what it would be if it had grown with revenue (${money(before * (1 + revenueGrowth), input.currency)}), as a week.`),
              because: [{ domain: 'MARGIN', summary: `${category.label} grew ${Math.round(growth * 100)}% against revenue's ${Math.round(revenueGrowth * 100)}%.`, evidenceKeys: ['cost', 'previousCost', 'netRevenue', 'previousNetRevenue'] }],
              reviewAfterDays: 14,
            },
            impactScore: clamp01(gap / 0.5),
            confidenceScore: 0.8,
            urgencyScore: 0.4,
            evidenceQuality: 'HIGH',
            limitations,
            evidence: { currency: input.currency, source: 'MONEY_STATEMENT', category: category.key, cost: round(cost, 2), previousCost: round(before, 2), netRevenue: round(revNow, 2), previousNetRevenue: round(revBefore, 2), changes: { cost: round(growth, 4), netRevenue: round(revenueGrowth, 4), gap: round(gap, 4) } },
          });
        }
      }
    }
  }
  drafts.push(...moneyTrendDrafts({ input, base, limitations, revBase }));
  return drafts;
}

/** Weeks of history needed before a trend counts (three steps in the same direction). */
export const TREND_MIN_WEEKS = 4;
const TREND_MIN_WEEK_ORDERS = 5;
const TREND_MIN_MOVE = 0.03;

type TrendRule = {
  ruleId: string;
  title: string;
  /** Worse means the ratio goes up (a cost share) or down (margin). */
  worse: 'UP' | 'DOWN';
  /** The ratio for one week, or null when any part of it is not fully known. */
  ratio: (s: Statement) => number | null;
  label: string;
  leaf: string;
  /** The cost line this trend is about, and what to do to it (a verb phrase naming the lever). */
  lever: { key: string; label: string; verb: string };
};

const share = (part: (s: Statement) => Line) => (s: Statement) => {
  const cost = known(part(s));
  const revenue = known(s.revenue.netRevenue);
  return cost === null || revenue === null || revenue <= 0 ? null : cost / revenue;
};

const TREND_RULES: TrendRule[] = [
  {
    ruleId: 'money_margin_sustained_decline',
    title: 'Net margin has fallen week after week',
    worse: 'DOWN',
    ratio: (s) => {
      const profit = known(s.netProfit);
      const base = revenueBase(s);
      return profit === null || base === null || base <= 0 ? null : profit / base;
    },
    label: 'Net margin',
    leaf: 'marginRatio',
    lever: { key: 'margin', label: 'Net margin', verb: 'Find the cost line that grew and bring it back down' },
  },
  {
    ruleId: 'money_ad_cost_share_rising',
    title: 'Ads take a bigger share of revenue every week',
    worse: 'UP',
    ratio: share((s) => s.adSpend),
    label: 'Ad spend as a share of net revenue',
    leaf: 'adSpendShare',
    lever: { key: 'adSpend', label: 'Ad spend', verb: 'Cut the campaigns that return less than break-even (see the Ads page) until ad spend grows no faster than sales' },
  },
  {
    ruleId: 'money_product_cost_share_rising',
    title: 'Product cost is eating more of each sale every week',
    worse: 'UP',
    ratio: share((s) => s.costs.cogs),
    label: 'Product cost as a share of net revenue',
    leaf: 'productCostShare',
    lever: { key: 'cogs', label: 'Product cost (COGS)', verb: 'Raise prices on your best sellers or renegotiate supplier cost' },
  },
];

function moneyTrendDrafts(args: {
  input: MoneyFindingInput;
  base: Pick<RecommendationDraft, 'ruleVersion' | 'category' | 'entityType' | 'entityId' | 'attributionPrecision'>;
  limitations: RecommendationLimitation[];
  revBase: number | null;
}): RecommendationDraft[] {
  // Only a run of consecutive full weeks counts; a quiet week in the middle breaks the history.
  const recent = (args.input.history ?? []).slice(-TREND_MIN_WEEKS);
  if (recent.length < TREND_MIN_WEEKS || recent.some((w) => w.statement.orders < TREND_MIN_WEEK_ORDERS)) return [];
  const drafts: RecommendationDraft[] = [];
  for (const rule of TREND_RULES) {
    const values = recent.map((w) => rule.ratio(w.statement));
    if (values.some((v) => v === null)) continue;
    const series = values as number[];
    let steps = 0;
    for (let i = 1; i < series.length; i++) {
      const delta = series[i]! - series[i - 1]!;
      if (rule.worse === 'UP' ? delta > 0 : delta < 0) steps++;
    }
    const total = rule.worse === 'UP' ? series[series.length - 1]! - series[0]! : series[0]! - series[series.length - 1]!;
    if (steps < TREND_MIN_WEEKS - 1 || total < TREND_MIN_MOVE) continue;
    const first = recent[0]!;
    const last = recent[recent.length - 1]!;
    // Margin moves on the revenue base (net + shipping); the cost shares move on net revenue. The latest week is the weekly scale.
    const lastBase = rule.ruleId === 'money_margin_sustained_decline' ? revenueBase(last.statement) : known(last.statement.revenue.netRevenue);
    const weeklyLoss = lastBase === null || lastBase <= 0 ? null : Math.round(total * lastBase);
    const weeksEvidence: Record<string, Record<string, number>> = {};
    recent.forEach((w, i) => {
      weeksEvidence[`ending_${w.to.replace(/-/g, '_')}`] = { [rule.leaf]: round(series[i]!, 4), orders: w.statement.orders };
    });
    drafts.push({
      ...args.base,
      ruleId: rule.ruleId,
      externalEntityId: null,
      observationStart: day(first.from),
      observationEnd: day(last.to, true),
      comparisonStart: null,
      comparisonEnd: null,
      severity: total >= 0.1 ? 'HIGH' : 'MEDIUM',
      title: rule.title,
      summary: `${rule.label} went from ${Math.round(series[0]! * 1000) / 10}% to ${Math.round(series[series.length - 1]! * 1000) / 10}% over ${recent.length} weeks, worse every week.`,
      suggestedAction: `${rule.lever.verb}: ${rule.label.toLowerCase()} went from ${Math.round(series[0]! * 1000) / 10}% to ${Math.round(series[series.length - 1]! * 1000) / 10}%, which costs about ${weeklyLoss === null ? 'an unknown amount' : money(weeklyLoss, args.input.currency)} a week against ${first.from}.`,
      decision: {
        action: 'CUT',
        target: { type: 'COST_LINE', id: rule.lever.key, name: rule.lever.label },
        moneyAtStake:
          weeklyLoss === null
            ? unknownMoney('The latest week has no known revenue base, so the weekly loss cannot be worked out.')
            : weeklyAmount(weeklyLoss, args.input.currency, `${Math.round(total * 1000) / 10} points × ${money(lastBase!, args.input.currency)} of revenue in the latest week (${last.from} to ${last.to}), against the level in the week of ${first.from}.`),
        because: [{ domain: 'MARGIN', summary: `${rule.label} moved ${Math.round(total * 1000) / 10} points the wrong way over ${recent.length} weeks, every week.`, evidenceKeys: ['firstWeek', 'latestWeek', 'movement.totalPoints'] }],
        reviewAfterDays: 14,
      },
      impactScore: clamp01(total / 0.15),
      confidenceScore: 0.8,
      urgencyScore: total >= 0.1 ? 0.7 : 0.5,
      evidenceQuality: 'HIGH',
      limitations: args.limitations,
      evidence: {
        currency: args.input.currency,
        source: 'MONEY_STATEMENT',
        weeksCompared: recent.length,
        firstWeek: round(series[0]!, 4),
        latestWeek: round(series[series.length - 1]!, 4),
        movement: { totalPoints: round(total, 4), worseWeeks: steps },
        weeks: weeksEvidence,
      },
    });
  }
  return drafts;
}
