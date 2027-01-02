/**
 * One month as an accountant reads it (AHM-325, docs/PROFIT_AND_LOSS.md). Pure: no database, no clock. Every figure is a line
 * of the Money statement or the expense groups behind its cost lines, so the two screens cannot differ. The only new figure is
 * gross profit, net sales less product costs.
 */
import { adsBlockedGap, adSpendGap } from '../../lib/ad-spend-gap.js';
import { addDateDays } from '../../lib/store-dates.js';
import { AD_PROVIDERS, type AdProvider, type BucketStatement, type Line, type Measure, type OrderMoney, type Statement, type ValueState } from './money-statement.js';

export const PROFIT_AND_LOSS_CONTRACT_VERSION = 1;

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export type PnlSection = 'SALES' | 'PRODUCT' | 'ORDERS' | 'ADS' | 'EXPENSES' | 'OUTSIDE';
export type PnlCategory = 'OPERATIONS' | 'MARKETING' | 'OTHER';
export interface PnlMissing {
  code: string;
  count: number | null;
  fixPath: string | null;
}
export interface PnlNote {
  code: string;
  amount?: number;
  date?: string;
  count?: number;
  /** `amount` is only the part that is known: some orders are not read yet. */
  atLeast?: true;
}

/** One line of one month, before it is compared with another. */
export interface PnlFigure {
  key: string;
  label: string;
  section: PnlSection;
  kind: 'LINE' | 'TOTAL' | 'INFO';
  sign: 1 | -1 | 0;
  id: string | null;
  amount: number | null;
  knownAmount: number;
  state: ValueState;
  missing: PnlMissing[];
  notes: PnlNote[];
  category: PnlCategory | null;
}

export interface PnlLine extends PnlFigure {
  previous: number | null;
  previousState: ValueState | 'NONE';
  change: number | null;
  changePercent: number | null;
  hasDetail: boolean;
}

export interface PnlExpenseGroup {
  id: string | null;
  name: string | null;
  category: string;
  amount: number | null;
  knownAmount: number;
  notConverted: number;
}

export interface PnlAdChannel {
  provider: (typeof AD_PROVIDERS)[number];
  state: 'CURRENT' | 'STOPPED' | 'DISCONNECTED';
  knownThrough: string | null;
  knownFrom?: string | null;
}

/** One counted order, as far as its gaps go. */
interface GapRow {
  money: Pick<OrderMoney, 'paymentFeesActual' | 'paymentFeesEstimated' | 'shippingCost'>;
  returnLossUnknown: boolean;
  gaps: { unitsWithoutCost: number; unreadableLines: number; refundsWithoutProduct: number };
}

/** How many of each thing the orders of a period miss. */
export function profitAndLossGaps(rows: readonly GapRow[], ordersTaxNotRead: number): PnlInput['gaps'] {
  const count = (pick: (row: GapRow) => number) => rows.reduce((total, row) => total + pick(row), 0);
  const incomplete = (m: { known: number; total: number }) => (m.total === 0 || m.known < m.total ? 1 : 0);
  return {
    unitsWithoutCost: count((r) => r.gaps.unitsWithoutCost),
    ordersWithoutFee: count((r) => incomplete({ known: r.money.paymentFeesActual.known + r.money.paymentFeesEstimated.known, total: r.money.paymentFeesActual.total + r.money.paymentFeesEstimated.total })),
    ordersWithoutShippingCost: count((r) => incomplete(r.money.shippingCost)),
    returnedOrdersNotChecked: count((r) => (r.returnLossUnknown ? 1 : 0)),
    refundsWithoutProduct: count((r) => r.gaps.refundsWithoutProduct),
    unreadableLines: count((r) => r.gaps.unreadableLines),
    ordersTaxNotRead,
  };
}

export interface PnlInput {
  month: string;
  /** The first day, when it is not the first of `month`. */
  from?: string;
  to: string;
  total: Statement;
  groups: PnlExpenseGroup[];
  cashOnly: { amount: number | null; knownAmount: number } | null;
  /** How many of each thing is missing. */
  gaps: {
    unitsWithoutCost: number;
    ordersWithoutFee: number;
    ordersWithoutShippingCost: number;
    returnedOrdersNotChecked: number;
    refundsWithoutProduct: number;
    unreadableLines: number;
    ordersTaxNotRead: number;
  };
  /** More orders than one read allows: every line made of orders is then Unknown, not a part. */
  truncated: boolean;
  adsBlocked: boolean;
  adChannels: PnlAdChannel[] | null;
  pendingReturnLoss: number;
  /** Returned orders that count as back in stock only because of the store's setting (AHM-328). */
  returnsBySetting?: number;
  /** VAT inside prices that sales and profit still hold (`VAT_IN_SALES`). Null: none, or it is taken out. */
  vatInSales?: { orders: number; amount: number; unread?: number } | null;
}

const CATEGORY_LABEL: Record<string, string> = {
  RENT: 'Rent', SALARIES: 'Salaries', SOFTWARE: 'Software', SHOPIFY: 'Shopify', OPERATIONS: 'Operations', MARKETING: 'Marketing', PACKAGING: 'Packaging', OTHER: 'Other',
};
const AD_LABEL = { META: 'Meta ads', TIKTOK: 'TikTok ads', GOOGLE_ADS: 'Google ads' } as const;
const INTEGRATIONS = '/app/integrations#shopify-integration';

const categoryOf = (category: string): PnlCategory => (category === 'OPERATIONS' || category === 'MARKETING' ? category : 'OTHER');
const readable = (category: string) => CATEGORY_LABEL[category] ?? category.charAt(0) + category.slice(1).toLowerCase();

const figure = (over: Partial<PnlFigure> & Pick<PnlFigure, 'key' | 'label' | 'section'>): PnlFigure => ({
  kind: 'LINE', sign: -1, id: null, amount: 0, knownAmount: 0, state: 'KNOWN', missing: [], notes: [], category: null, ...over,
});
const ofLine = (line: Line) => ({ amount: line.amount, knownAmount: line.knownAmount, state: line.state });
const gap = (code: string, count: number | null, fixPath: string | null): PnlMissing[] => [{ code, count, fixPath }];
/** A line that is not fully known says why; a known one says nothing. */
const why = (line: Line, missing: PnlMissing[]) => (line.state === 'KNOWN' ? [] : missing);

/** A total is a sum of the lines above it: known only when every part is, and then it names everything its parts miss. */
function totalOf(key: string, label: string, section: PnlSection, line: Line, parts: PnlFigure[]): PnlFigure {
  const missing = new Map<string, PnlMissing>();
  for (const part of parts)
    for (const item of part.missing) {
      const at = `${item.code} ${item.fixPath}`;
      const seen = missing.get(at);
      // Each expense line counts its own unconverted payments. The sales lines repeat one count.
      // A count that is not known stays not known.
      const added = seen && item.code === 'EXCHANGE_RATE' && part.kind === 'LINE' ? (seen.count === null || item.count === null ? null : seen.count + item.count) : item.count;
      missing.set(at, { ...item, count: added });
    }
  return figure({ key, label, section, kind: 'TOTAL', sign: 0, ...ofLine(line), missing: [...missing.values()], notes: [] });
}

/** The lines of one month, in the order of the contract. */
export function profitAndLossFigures(input: PnlInput): PnlFigure[] {
  const { total, gaps } = input;
  const { revenue, costs } = total;
  const salesMissing: PnlMissing[] = [
    ...(gaps.refundsWithoutProduct > 0 ? gap('REFUND_WITHOUT_PRODUCT', gaps.refundsWithoutProduct, '/app/orders') : []),
    ...(gaps.unreadableLines > 0 ? gap('LINE_NOT_READABLE', gaps.unreadableLines, INTEGRATIONS) : []),
    ...(gaps.ordersTaxNotRead > 0 ? gap('TAX_NOT_READ', gaps.ordersTaxNotRead, INTEGRATIONS) : []),
  ];
  // A refund that belongs to no product leaves only the refunds unknown.
  const sales = (key: string, label: string, sign: 1 | -1, line: Line) =>
    figure({ key, label, section: 'SALES', sign, ...ofLine(line), missing: why(line, salesMissing.filter((item) => key === 'refunds' || item.code !== 'REFUND_WITHOUT_PRODUCT')) });
  const salesLines = [
    sales('grossSales', 'Gross sales', 1, revenue.grossSales),
    sales('discounts', 'Discounts', -1, revenue.discounts),
    sales('refunds', 'Refunds', -1, revenue.refunds),
    ...(revenue.taxInPrices ? [sales('taxInPrices', 'VAT collected from customers', -1, revenue.taxInPrices)] : []),
  ];
  const netSales = totalOf('netSales', 'Net sales', 'SALES', revenue.netRevenue, salesLines);

  const vatNote: PnlNote[] = input.vatInSales ? [{ code: 'VAT_IN_SALES', amount: input.vatInSales.amount, count: input.vatInSales.orders, ...(input.vatInSales.unread ? { atLeast: true as const } : {}) }] : [];
  salesLines[0]!.notes = vatNote;

  const productCosts = figure({
    key: 'productCosts', label: 'Product costs', section: 'PRODUCT', ...ofLine(costs.cogs),
    missing: why(costs.cogs, gap('PRODUCT_COST', gaps.unitsWithoutCost > 0 ? gaps.unitsWithoutCost : null, '/app/finance?tab=costs')),
  });
  const known = netSales.amount !== null && productCosts.amount !== null;
  const gross: Line = {
    amount: known ? round(netSales.amount! - productCosts.amount!) : null,
    knownAmount: round(netSales.knownAmount - productCosts.knownAmount),
    state: known ? 'KNOWN' : netSales.state === 'UNKNOWN' && productCosts.state === 'UNKNOWN' ? 'UNKNOWN' : 'PARTIAL',
    coverage: null, sources: ['DERIVED'], notes: [],
  };
  const grossProfit = totalOf('grossProfit', 'Gross profit', 'PRODUCT', gross, [netSales, productCosts]);

  const pending: PnlNote[] = input.pendingReturnLoss !== 0 ? [{ code: 'RETURNS_NOT_CONFIRMED', amount: input.pendingReturnLoss }] : [];
  const order = (key: string, label: string, sign: 1 | -1, line: Line, missing: PnlMissing[], notes: PnlNote[] = []) =>
    figure({ key, label, section: 'ORDERS', sign, ...ofLine(line), missing: why(line, missing), notes });
  const orderLines = [
    order('shippingCharged', 'Shipping charged', 1, revenue.shippingCharged, gaps.ordersTaxNotRead > 0 ? gap('TAX_NOT_READ', gaps.ordersTaxNotRead, INTEGRATIONS) : gap('SHIPPING_CHARGE', null, INTEGRATIONS)),
    order('shippingCost', 'Shipping cost', -1, costs.shippingCost, gap('SHIPPING_COST', gaps.ordersWithoutShippingCost || null, '/app/settings?tab=shipping')),
    order('paymentFees', 'Payment fees', -1, costs.paymentFees, gap('PAYMENT_FEE', gaps.ordersWithoutFee || null, '/app/finance?tab=costs')),
    order('returnLosses', 'Return losses', -1, costs.returnLoss, gap('RETURN_NOT_CHECKED', gaps.returnedOrdersNotChecked || null, `/app/finance?tab=returns&month=${input.month}`), [...pending, ...(input.returnsBySetting ? [{ code: 'RETURNS_BY_SETTING', count: input.returnsBySetting }] : [])]),
    order('otherOrderCosts', 'Other order costs', -1, costs.otherCosts, gap('OTHER_COST', null, '/app/finance?tab=costs')),
  ];
  const beforeAds = totalOf('profitBeforeAds', 'Profit before ads', 'ORDERS', total.contributionBeforeAds, [grossProfit, ...orderLines]);

  const channels = new Map((input.adChannels ?? []).map((c) => [c.provider, c]));
  const adLines: PnlFigure[] = [];
  const adNotes: PnlNote[] = [];
  for (const provider of AD_PROVIDERS) {
    const line = total.adSpend.byChannel[provider];
    const channel = channels.get(provider);
    if (line.connection !== 'CONNECTED' && line.knownAmount === 0 && line.state === 'KNOWN') continue;
    const notes: PnlNote[] = [];
    if (channel?.state === 'CURRENT' && channel.knownThrough !== null && channel.knownThrough < input.to) notes.push({ code: 'ADS_KNOWN_UP_TO', date: channel.knownThrough });
    if (channel?.state === 'DISCONNECTED' && channel.knownThrough !== null && channel.knownThrough < input.to) notes.push({ code: 'ADS_DISCONNECTED', date: channel.knownThrough });
    // A disconnected channel is said on its own line; the totals only say up to which day spend is read.
    adNotes.push(...notes.filter((note) => note.code === 'ADS_KNOWN_UP_TO'));
    const missing: PnlMissing[] = [input.adsBlocked ? adsBlockedGap() : adSpendGap(provider, channel, { from: input.from ?? `${input.month}-01`, to: input.to })];
    adLines.push(figure({ key: `ads:${provider}`, id: provider, label: AD_LABEL[provider], section: 'ADS', ...ofLine(line), missing: why(line, missing), notes }));
  }
  if (total.adVat && (total.adVat.state !== 'KNOWN' || total.adVat.knownAmount !== 0))
    adLines.push(figure({ key: 'adVat', label: 'VAT on ad bills', section: 'ADS', ...ofLine(total.adVat), missing: why(total.adVat, adLines.find((line) => line.missing.length > 0)?.missing ?? []), notes: [] }));
  const afterAds = totalOf('profitAfterAds', 'Profit after ads', 'ADS', total.contributionAfterAds, [beforeAds, ...adLines]);
  afterAds.notes = adNotes;

  // One line per group of the merchant, one per category for what has no group, the largest first.
  const grouped = new Map<string, { id: string | null; label: string; category: string; amount: number; notConverted: number }>();
  for (const group of input.groups) {
    const key = group.id ?? `OLDER:${group.category}`;
    const entry = grouped.get(key) ?? { id: group.id, label: group.id ? (group.name ?? 'Group') : `${readable(group.category)} (without a group)`, category: group.category, amount: 0, notConverted: 0 };
    entry.amount = round(entry.amount + group.knownAmount);
    entry.notConverted += group.notConverted;
    grouped.set(key, entry);
  }
  const expenseLines = [...grouped.entries()]
    .sort(([, a], [, b]) => b.amount - a.amount || a.label.localeCompare(b.label))
    .map(([key, group]) =>
      figure({
        key: `expense:${key}`, id: group.id, label: group.label, section: 'EXPENSES', category: categoryOf(group.category),
        amount: group.notConverted > 0 ? null : group.amount, knownAmount: group.amount,
        state: group.notConverted > 0 ? (group.amount === 0 ? 'UNKNOWN' : 'PARTIAL') : 'KNOWN',
        missing: group.notConverted > 0 ? gap('EXCHANGE_RATE', group.notConverted, `/app/finance?tab=entries&month=${input.month}`) : [],
      }),
    );
  const net = totalOf('netProfit', 'Net profit', 'EXPENSES', total.netProfit, [afterAds, ...expenseLines]);
  net.notes = [...vatNote, ...pending, ...adNotes];

  const outside: PnlFigure[] = [
    ...(total.taxCollected ? [figure({ key: 'taxCollected', label: 'All VAT customers paid, shipping included', section: 'OUTSIDE', kind: 'INFO', sign: 0, ...ofLine(total.taxCollected), missing: why(total.taxCollected, gaps.ordersTaxNotRead > 0 ? gap('TAX_NOT_READ', gaps.ordersTaxNotRead, INTEGRATIONS) : []) })] : []),
    ...(input.cashOnly ? [figure({ key: 'cashOnly', label: 'Paid out but not a cost', section: 'OUTSIDE', kind: 'INFO', sign: 0, amount: input.cashOnly.amount, knownAmount: input.cashOnly.knownAmount, state: input.cashOnly.amount === null ? (input.cashOnly.knownAmount === 0 ? 'UNKNOWN' : 'PARTIAL') : 'KNOWN', missing: input.cashOnly.amount === null ? gap('EXCHANGE_RATE', null, `/app/finance?tab=entries&month=${input.month}`) : [] })] : []),
  ];

  const lines = [...salesLines, netSales, productCosts, grossProfit, ...orderLines, beforeAds, ...adLines, afterAds, ...expenseLines, net, ...outside];
  if (!input.truncated) return lines;
  // A part of the orders is not the month: everything made of orders is Unknown.
  const fromOrders = new Set(['grossSales', 'discounts', 'refunds', 'taxInPrices', 'netSales', 'productCosts', 'grossProfit', 'shippingCharged', 'shippingCost', 'paymentFees', 'returnLosses', 'otherOrderCosts', 'profitBeforeAds', 'profitAfterAds', 'netProfit', 'taxCollected']);
  // What does not come from the orders is still missing for its own reason, and is said beside it.
  const notFromOrders = new Set(['EXCHANGE_RATE', 'ADS_STOPPED', 'ADS_BEFORE_FIRST_READ', 'ADS_OTHER_CURRENCY', 'ADS_NOT_AVAILABLE']);
  const tooMany = gap('TOO_MANY_ORDERS', null, null);
  return lines.map((line) => (fromOrders.has(line.key) ? { ...line, amount: null, state: 'UNKNOWN' as const, missing: [...tooMany, ...line.missing.filter((item) => notFromOrders.has(item.code))] } : line));
}

/** The month's lines beside the month before. `previous` null: that month is before the store's first order. */
export function compareProfitAndLoss(current: PnlFigure[], previous: PnlFigure[] | null): PnlLine[] {
  const before = new Map((previous ?? []).map((line) => [line.key, line]));
  // A group or a channel that only had money the month before is still a line, with 0 now.
  const gone = (previous ?? []).filter((line) => (line.section === 'EXPENSES' || line.section === 'ADS') && line.kind === 'LINE' && !current.some((c) => c.key === line.key));
  const lines = [...current];
  for (const line of gone) {
    const at = lines.findIndex((l) => l.kind === 'TOTAL' && l.section === line.section);
    lines.splice(at, 0, { ...line, amount: 0, knownAmount: 0, state: 'KNOWN', missing: [], notes: [] });
  }
  // The channels keep their order, also one that only had spend the month before.
  const ads = lines.filter((l) => l.section === 'ADS' && l.kind === 'LINE').sort((a, b) => AD_PROVIDERS.indexOf(a.id as AdProvider) - AD_PROVIDERS.indexOf(b.id as AdProvider));
  if (ads.length > 0) lines.splice(lines.indexOf(lines.find((l) => l.section === 'ADS' && l.kind === 'LINE')!), ads.length, ...ads);
  return lines.map((line) => {
    const was = before.get(line.key);
    // A line that did not exist that month had nothing: a known 0.
    const amount = previous === null ? null : was ? was.amount : 0;
    const change = line.amount !== null && amount !== null ? round(line.amount - amount) : null;
    return {
      ...line,
      previous: amount,
      previousState: previous === null ? ('NONE' as const) : (was?.state ?? 'KNOWN'),
      change,
      // Against almost nothing the percent is in the thousands and says nothing; the change in money stays.
      changePercent: change !== null && amount !== null && amount > 0 && Math.abs(change) <= amount * 10 ? round((change / amount) * 100) : null,
      // A group with nothing this month has no expenses to list.
      hasDetail: line.kind === 'LINE' && !gone.some((g) => g.section === 'EXPENSES' && g.key === line.key),
    };
  });
}

const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

/** The days of a month and of the month it is compared with. The current month runs up to today, against the same days before. */
export function monthRanges(month: string, today: string) {
  const from = `${month}-01`;
  const end = lastDay(month);
  const complete = end < today;
  const to = complete ? end : today;
  const previousMonth = addDateDays(from, -1).slice(0, 7);
  const previousEnd = lastDay(previousMonth);
  const sameDay = `${previousMonth}-${to.slice(8)}`;
  return {
    range: { from, to },
    complete,
    previousMonth,
    previousRange: { from: `${previousMonth}-01`, to: complete || sameDay > previousEnd ? previousEnd : sameDay },
  };
}

export const PNL_DETAIL_ROWS = 100;

export interface PnlDetailRow {
  id: string;
  label: string;
  amount: number | null;
  state: ValueState;
  /** On a PARTIAL row: the part that is known. */
  knownAmount?: number;
  days?: number;
}

const rowOf = (id: string, label: string, line: Pick<Line, 'amount' | 'state'>): PnlDetailRow => ({ id, label, amount: line.amount, state: line.state });
const SHIPPING_SOURCE: Record<string, string> = { COURIER: 'Courier fees', SHOPIFY_SHIPPING_CHARGE: 'Shopify shipping charge', MERCHANT_RULE: 'Your own rate', UNKNOWN: 'No source' };

const DAY_LINES: Record<string, (s: Statement) => Line | undefined> = {
  grossSales: (s) => s.revenue.grossSales,
  discounts: (s) => s.revenue.discounts,
  refunds: (s) => s.revenue.refunds,
  taxInPrices: (s) => s.revenue.taxInPrices,
  shippingCharged: (s) => s.revenue.shippingCharged,
  returnLosses: (s) => s.costs.returnLoss,
  adVat: (s) => s.adVat,
};

const sum = (measures: Measure[]) => measures.reduce((a, b) => ({ amount: round(a.amount + b.amount), known: a.known + b.known, total: a.total + b.total }), { amount: 0, known: 0, total: 0 });
const ofMeasure = (m: Measure) => ({ amount: m.known === m.total ? m.amount : null, state: (m.known === m.total ? 'KNOWN' : m.known === 0 ? 'UNKNOWN' : 'PARTIAL') as ValueState });

/** What a line of the orders, ads or returns is made of. Null: the line has no such detail (a total, or an expense group). */
export function profitAndLossDetail(key: string, input: { total: Statement; days: BucketStatement[]; orders: OrderMoney[] }): { by: string; rows: PnlDetailRow[] } | null {
  const provider = AD_PROVIDERS.find((p) => key === `ads:${p}`);
  const daily: ((s: Statement) => Line | undefined) | undefined = provider ? (s) => s.adSpend.byChannel[provider as AdProvider] : Object.hasOwn(DAY_LINES, key) ? DAY_LINES[key] : undefined;
  if (daily) {
    const rows = input.days.flatMap((bucket) => {
      const line = daily(bucket.statement);
      return !line || (line.state === 'KNOWN' && line.knownAmount === 0) ? [] : [rowOf(bucket.from, bucket.from, line)];
    });
    return { by: 'day', rows };
  }
  const { costs } = input.total;
  if (key === 'productCosts') return { by: 'cost', rows: [rowOf('unit', 'Cost price', costs.cogs.components.unit), rowOf('custom', 'Extra costs', costs.cogs.components.custom)] };
  if (key === 'paymentFees') {
    const actual = rowOf('actual', 'Real fees', costs.paymentFees.components.actual);
    const { estimated } = costs.paymentFees.components;
    if (costs.paymentFees.state === 'KNOWN') return { by: 'kind', rows: [actual, rowOf('estimated', 'Estimated by your rules', estimated)] };
    // A fee that is not known is counted with the estimates: what was estimated stays on its row, and the gap is its own row.
    const known: PnlDetailRow[] = estimated.knownAmount === 0 ? [] : [{ id: 'estimated', label: 'Estimated by your rules', amount: estimated.knownAmount, state: 'KNOWN' }];
    return { by: 'kind', rows: [actual, ...known, { id: 'unknown', label: 'Not known', amount: null, state: 'UNKNOWN' }] };
  }
  if (key === 'shippingCost') {
    const sources = [...new Set(input.orders.map((o) => o.shippingSource))];
    return { by: 'source', rows: sources.map((source) => rowOf(source, SHIPPING_SOURCE[source] ?? source, ofMeasure(sum(input.orders.filter((o) => o.shippingSource === source).map((o) => o.shippingCost))))) };
  }
  if (key === 'otherOrderCosts') {
    const rows: PnlDetailRow[] = Object.entries(costs.otherCosts.byCategory).map(([category, amount]) => ({ id: category, label: readable(category), amount, state: 'KNOWN' }));
    return { by: 'category', rows: costs.otherCosts.state === 'KNOWN' ? rows : [...rows, { id: 'unknown', label: 'Not known', amount: null, state: 'UNKNOWN' }] };
  }
  return null;
}

/** The largest first, at most 100 rows; the rest are one row "Other", so the rows still add up to the line. */
export function capDetail(rows: PnlDetailRow[]): PnlDetailRow[] {
  const sorted = [...rows].sort((a, b) => (b.amount ?? -Infinity) - (a.amount ?? -Infinity) || a.label.localeCompare(b.label));
  if (sorted.length <= PNL_DETAIL_ROWS) return sorted;
  const rest = sorted.slice(PNL_DETAIL_ROWS - 1);
  const known = rest.every((row) => row.amount !== null);
  return [...sorted.slice(0, PNL_DETAIL_ROWS - 1), { id: 'other', label: 'Other', amount: known ? round(rest.reduce((s, row) => s + row.amount!, 0)) : null, state: known ? 'KNOWN' : 'PARTIAL' }];
}
