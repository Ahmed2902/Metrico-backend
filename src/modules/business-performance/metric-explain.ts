import { adCostFactor, type Line, type Statement } from './money-statement.js';

/**
 * "How it adds up" (AHM-289). Pure. One explain per headline metric: the formula in plain words, each input with its value, state and
 * source, what is missing, and whether the inputs add up to the number shown. No new calculation: every input is a line of the same
 * Money statement the screens read, so the explain cannot disagree with them. A missing input makes the result Unknown or Partial
 * and is named; it is never shown as 0.
 */
export const EXPLAIN_METRICS = ['sales', 'netProfit', 'contributionAfterAds', 'adSpend', 'roas', 'breakEvenRoas', 'deliveryRate', 'codCollected'] as const;
export type ExplainMetric = (typeof EXPLAIN_METRICS)[number];
export type Screen = 'HOME' | 'MONEY' | 'ADS' | 'DELIVERY' | 'COSTS';
type State = 'KNOWN' | 'PARTIAL' | 'UNKNOWN';

export interface ExplainInput {
  key: string;
  label: string;
  /** +1 adds to the result, -1 subtracts, 0 is a reference (a divisor, a count) that is not summed. */
  sign: 1 | -1 | 0;
  amount: number | null;
  knownAmount: number;
  state: State;
  sources: string[];
  screen: Screen;
  coverage: { known: number; total: number } | null;
}

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

function fromLine(key: string, label: string, sign: 1 | -1 | 0, line: Line, screen: Screen): ExplainInput {
  return { key, label, sign, amount: line.amount, knownAmount: line.knownAmount, state: line.state, sources: line.sources, screen, coverage: line.coverage };
}

function count(key: string, label: string, value: number, screen: Screen, source: string): ExplainInput {
  return { key, label, sign: 0, amount: value, knownAmount: value, state: 'KNOWN', sources: [source], screen, coverage: null };
}

function missingOf(inputs: ExplainInput[]) {
  return inputs
    .filter((i) => i.state !== 'KNOWN')
    .map((i) => ({ key: i.key, label: i.label, reason: i.coverage && i.coverage.total > 0 ? `${i.coverage.known} of ${i.coverage.total} are known.` : 'Not known for this period.' }));
}

export interface CourierFlow {
  connected: boolean;
  codCollected: number;
  fees: number;
  net: number;
  delivered: number;
  returned: number;
}

interface Built {
  label: string;
  formula: string;
  unit: 'AMOUNT' | 'RATIO' | 'PERCENT';
  headline: Line | { amount: number | null; knownAmount: number; state: State };
  inputs: ExplainInput[];
  /** The result computed from the inputs, null when an input is Unknown. */
  computed: number | null;
  unavailable?: string;
}

function summed(inputs: ExplainInput[]): number | null {
  const parts = inputs.filter((i) => i.sign !== 0);
  return parts.some((i) => i.amount === null) ? null : round(parts.reduce((s, i) => s + i.sign * (i.amount as number), 0));
}

function build(metric: ExplainMetric, s: Statement, courier: CourierFlow | null): Built {
  const r = s.revenue;
  const c = s.costs;
  switch (metric) {
    case 'sales': {
      const inputs = [fromLine('grossSales', 'Product sales before discounts', 1, r.grossSales, 'MONEY'), fromLine('discounts', 'Discounts', -1, r.discounts, 'MONEY'), fromLine('refunds', 'Refunds', -1, r.refunds, 'MONEY'), ...(r.taxInPrices ? [fromLine('taxInPrices', 'VAT collected from customers', -1, r.taxInPrices, 'MONEY')] : [])];
      const formula = r.taxInPrices
        ? 'Sales = product sales before discounts − discounts − refunds − the VAT inside those prices (customer-paid shipping is its own line).'
        : 'Sales = product sales before discounts − discounts − refunds, at your Shopify prices: VAT is included when your prices include it (customer-paid shipping is its own line).';
      return { label: 'Sales', formula, unit: 'AMOUNT', headline: r.netRevenue, inputs, computed: summed(inputs) };
    }
    case 'contributionAfterAds': {
      const inputs = [
        fromLine('netRevenue', 'Sales', 1, r.netRevenue, 'MONEY'),
        fromLine('shippingCharged', 'Shipping charged to customers', 1, r.shippingCharged, 'MONEY'),
        fromLine('cogs', 'Product cost', -1, c.cogs, 'COSTS'),
        fromLine('shippingCost', 'Shipping cost', -1, c.shippingCost, 'DELIVERY'),
        fromLine('paymentFees', 'Payment fees', -1, c.paymentFees, 'MONEY'),
        fromLine('returnLoss', 'Return loss', -1, c.returnLoss, 'DELIVERY'),
        fromLine('otherCosts', 'Other costs', -1, c.otherCosts, 'COSTS'),
        fromLine('adSpend', 'Ad spend', -1, s.adSpend, 'ADS'),
        ...(s.adVat ? [fromLine('adVat', 'VAT on ad bills', -1, s.adVat, 'MONEY')] : []),
      ];
      return { label: 'Contribution after ads', formula: 'Contribution after ads = sales + shipping charged − product cost − shipping cost − payment fees − return loss − other costs − ad spend' + (s.adVat ? ' − the VAT on ad bills, which you do not get back.' : '.'), unit: 'AMOUNT', headline: s.contributionAfterAds, inputs, computed: summed(inputs) };
    }
    case 'netProfit': {
      const inputs = [
        fromLine('contributionAfterAds', 'Contribution after ads', 1, s.contributionAfterAds, 'MONEY'),
        fromLine('fixedCosts', 'Fixed monthly costs', -1, s.fixedCosts, 'COSTS'),
        fromLine('oneOffExpenses', 'One-off expenses', -1, s.oneOffExpenses, 'COSTS'),
      ];
      return { label: 'Net profit', formula: 'Net profit = contribution after ads − fixed monthly costs − one-off expenses.', unit: 'AMOUNT', headline: s.netProfit, inputs, computed: summed(inputs) };
    }
    case 'adSpend': {
      const inputs = (['META', 'TIKTOK', 'GOOGLE_ADS'] as const).map((p) => fromLine(p, p === 'GOOGLE_ADS' ? 'Google Ads (Beta)' : p === 'META' ? 'Meta' : 'TikTok', 1, s.adSpend.byChannel[p], 'ADS'));
      return { label: 'Ad spend', formula: 'Ad spend = Meta + TikTok + Google Ads (Beta) spend for the dates, in the store currency.', unit: 'AMOUNT', headline: s.adSpend, inputs, computed: summed(inputs) };
    }
    case 'roas': {
      const inputs = [fromLine('netRevenue', 'Sales (numerator)', 0, r.netRevenue, 'MONEY'), fromLine('adSpend', 'Ad spend (divisor)', 0, s.adSpend, 'ADS')];
      const [sales, spend] = [r.netRevenue.amount, s.adSpend.amount];
      const value = sales !== null && spend !== null && spend > 0 ? round(sales / spend) : null;
      return { label: 'ROAS', formula: 'ROAS = sales ÷ ad spend. It uses Shopify sales, not what the ad platform reports.', unit: 'RATIO', headline: { amount: value, knownAmount: value ?? 0, state: value === null ? 'UNKNOWN' : 'KNOWN' }, inputs, computed: value, unavailable: spend === 0 ? 'No ad spend in this period.' : undefined };
    }
    case 'breakEvenRoas': {
      const inputs = [fromLine('netRevenue', 'Sales (numerator)', 0, r.netRevenue, 'MONEY'), fromLine('contributionBeforeAds', 'Contribution before ads (divisor)', 0, s.contributionBeforeAds, 'MONEY')];
      const [sales, before] = [r.netRevenue.amount, s.contributionBeforeAds.amount];
      const value = sales !== null && before !== null && before > 0 ? round((sales / before) * adCostFactor(s)) : null;
      return { label: 'Break-even ROAS', formula: 'Break-even ROAS = sales ÷ contribution before ads: the return an ad must reach before it pays for itself' + (s.adVat ? ', raised by the VAT on ad bills.' : '.'), unit: 'RATIO', headline: { amount: value, knownAmount: value ?? 0, state: value === null ? 'UNKNOWN' : 'KNOWN' }, inputs, computed: value, unavailable: before !== null && before <= 0 ? 'Orders do not cover their own costs before ads, so no ROAS breaks even.' : undefined };
    }
    case 'deliveryRate': {
      if (!courier || !courier.connected) return { label: 'Delivery rate', formula: 'Delivery rate = delivered parcels ÷ (delivered + returned parcels).', unit: 'PERCENT', headline: { amount: null, knownAmount: 0, state: 'UNKNOWN' }, inputs: [], computed: null, unavailable: 'Connect a courier to see this.' };
      const closed = courier.delivered + courier.returned;
      const value = closed > 0 ? round((courier.delivered / closed) * 100, 1) : null;
      return { label: 'Delivery rate', formula: 'Delivery rate = delivered parcels ÷ (delivered + returned parcels), from the courier.', unit: 'PERCENT', headline: { amount: value, knownAmount: value ?? 0, state: value === null ? 'UNKNOWN' : 'KNOWN' }, inputs: [count('delivered', 'Delivered parcels', courier.delivered, 'DELIVERY', 'COURIER'), count('returned', 'Returned parcels', courier.returned, 'DELIVERY', 'COURIER')], computed: value };
    }
    case 'codCollected': {
      if (!courier || !courier.connected) return { label: 'Cash on delivery collected', formula: 'Cash collected by the courier, less its fees.', unit: 'AMOUNT', headline: { amount: null, knownAmount: 0, state: 'UNKNOWN' }, inputs: [], computed: null, unavailable: 'Connect a courier to see this.' };
      const inputs: ExplainInput[] = [
        { key: 'codCollected', label: 'Cash collected from customers', sign: 1, amount: courier.codCollected, knownAmount: courier.codCollected, state: 'KNOWN', sources: ['COURIER'], screen: 'DELIVERY', coverage: null },
        { key: 'fees', label: 'Courier fees', sign: -1, amount: courier.fees, knownAmount: courier.fees, state: 'KNOWN', sources: ['COURIER'], screen: 'DELIVERY', coverage: null },
      ];
      return { label: 'Cash on delivery, after courier fees', formula: 'Cash after fees = cash the courier collected − the courier’s fees.', unit: 'AMOUNT', headline: { amount: courier.net, knownAmount: courier.net, state: 'KNOWN' }, inputs, computed: summed(inputs) };
    }
  }
}

export function explainMetric(metric: ExplainMetric, statement: Statement, courier: CourierFlow | null, range: { from: string; to: string }, currency: string) {
  const built = build(metric, statement, courier);
  const state = built.unavailable ? ('UNKNOWN' as const) : built.headline.state;
  const headline = built.headline.amount;
  return {
    metric,
    label: built.label,
    formula: built.formula,
    unit: built.unit,
    currency: built.unit === 'AMOUNT' ? currency : null,
    range,
    value: headline,
    knownValue: built.headline.knownAmount,
    state,
    inputs: built.inputs,
    missing: missingOf(built.inputs),
    unavailable: built.unavailable ?? null,
    // Inputs that are all known must add up to the number shown; with an Unknown input there is nothing to compare.
    addsUp: { computed: built.computed, headline, matches: built.computed === null || headline === null ? null : Math.abs(built.computed - headline) <= 0.01 },
  };
}
