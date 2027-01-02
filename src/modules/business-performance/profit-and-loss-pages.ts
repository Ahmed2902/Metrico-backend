/**
 * The two pages behind the monthly statement (docs/PROFIT_AND_LOSS.md): months side by side, and every order of a month. Pure.
 * Nothing is worked out in a new way: a month is the statement's own lines, and an order is the figures the statement adds up.
 */
import { AD_PROVIDERS, type AdProvider, type Measure, type OrderMoney, type ValueState } from './money-statement.js';
import type { OrderDelivery } from './revenue-basis.js';
import type { PnlFigure, PnlMissing } from './profit-and-loss.js';

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export interface PnlCell {
  amount: number | null;
  /** The part that is known, for a month whose `amount` is null. Null when nothing of it is known: never 0 in place of Unknown. */
  knownAmount: number | null;
  state: ValueState;
  /** The amount as a share of net sales, in percent. Null when either is not known or there were no net sales. */
  shareOfNetSales: number | null;
  missing: PnlMissing[];
}

export interface PnlMonthsLine extends Pick<PnlFigure, 'key' | 'label' | 'section' | 'kind' | 'sign' | 'id' | 'category'> {
  /** One cell per month, in the order of the months. */
  cells: PnlCell[];
  /** All the months together. Null when one of them is not known. */
  total: Omit<PnlCell, 'missing'>;
}

const share = (amount: number | null, netSales: number | null) => (amount !== null && netSales !== null && netSales > 0 ? round((amount / netSales) * 100) : null);
const stateOf = (states: ValueState[]): ValueState => (states.every((s) => s === 'KNOWN') ? 'KNOWN' : states.every((s) => s === 'UNKNOWN') ? 'UNKNOWN' : 'PARTIAL');

/** The lines of several months beside each other, in the order of the statement. An ad channel or expense group a month does not have was 0 that month. */
export function profitAndLossMonths(months: PnlFigure[][]): PnlMonthsLine[] {
  const seen = new Map<string, PnlFigure>();
  // The newest month last, so a group keeps the name it has now.
  for (const lines of months) for (const line of lines) seen.set(line.key, line);
  const byKey = months.map((lines) => new Map(lines.map((line) => [line.key, line])));
  const amounts = (key: string) => byKey.map((lines) => (lines.has(key) ? lines.get(key)!.amount : 0));
  const sum = (values: Array<number | null>) => (values.some((v) => v === null) ? null : round(values.reduce<number>((a, b) => a + b!, 0)));
  const netSales = amounts('netSales');
  const netSalesTotal = sum(netSales);

  const rows = [...seen.values()].map((line): PnlMonthsLine => {
    const total = sum(amounts(line.key));
    const cells = byKey.map((lines, i): PnlCell => {
      const at = lines.get(line.key);
      const amount = at ? at.amount : 0;
      return { amount, knownAmount: amount ?? (at!.state === 'UNKNOWN' ? null : at!.knownAmount), state: at?.state ?? 'KNOWN', shareOfNetSales: share(amount, netSales[i]!), missing: at?.missing ?? [] };
    });
    const parts = cells.flatMap((c) => c.knownAmount ?? []);
    return {
      key: line.key, label: line.label, section: line.section, kind: line.kind, sign: line.sign, id: line.id, category: line.category,
      cells,
      total: { amount: total, knownAmount: total ?? (parts.length ? sum(parts) : null), state: stateOf(cells.map((c) => c.state)), shareOfNetSales: share(total, netSalesTotal) },
    };
  });

  // The statement's own order. Only channels and groups differ between months: channels keep theirs, groups go by what is known of them.
  const known = (key: string) => byKey.reduce((total, lines) => total + (lines.get(key)?.knownAmount ?? 0), 0);
  const variable = (line: PnlMonthsLine, section: string) => line.section === section && line.kind === 'LINE';
  const ads = rows.filter((l) => variable(l, 'ADS')).sort((a, b) => AD_PROVIDERS.indexOf(a.id as AdProvider) - AD_PROVIDERS.indexOf(b.id as AdProvider));
  const expenses = rows.filter((l) => variable(l, 'EXPENSES')).sort((a, b) => known(b.key) - known(a.key) || a.label.localeCompare(b.label));
  const fixed = rows.filter((l) => !variable(l, 'ADS') && !variable(l, 'EXPENSES'));
  return fixed.flatMap((line) => (line.key === 'profitAfterAds' ? [...ads, line] : line.key === 'netProfit' ? [...expenses, line] : [line]));
}

export const PNL_ORDER_AMOUNTS = ['grossSales', 'discounts', 'refunds', 'taxInPrices', 'netSales', 'productCosts', 'shippingCharged', 'shippingCost', 'paymentFees', 'otherOrderCosts', 'profit'] as const;
export type PnlOrderAmount = (typeof PNL_ORDER_AMOUNTS)[number];

export interface PnlOrder {
  orderId: string;
  date: string;
  /** Null: not known. `profit` is the order's own, before return losses, ads and expenses. `taxInPrices` is there only with the tax rule on. */
  amounts: Partial<Record<PnlOrderAmount, number | null>>;
  missing: string[];
  /** Units came back and nobody said what happened to them. It holds back the month's return losses, not this order's profit. */
  returnNotChecked: boolean;
  /** DELIVERED: the courier confirmed it. ASSUMED: nobody did. NOT_DELIVERED: refused or returned, so only its costs count. */
  delivery: OrderDelivery;
}

const add = (...measures: Measure[]) => measures.reduce((a, b) => ({ amount: a.amount + b.amount, known: a.known + b.known, total: a.total + b.total }));
const value = (m: Measure) => (m.known === m.total ? round(m.amount) : null);

/** One order as the statement counts it: the same measures, so the orders of a month add up to its lines. */
export function profitAndLossOrder(row: { orderId: string; date: string; money: OrderMoney; delivery: OrderDelivery; returnLossUnknown: boolean; gaps: { unitsWithoutCost: number; unreadableLines: number; refundsWithoutProduct: number } }): PnlOrder {
  const m = row.money;
  const plus = (values: Array<number | null>) => (values.some((v) => v === null) ? null : round(values.reduce<number>((a, b) => a + b!, 0)));
  const less = (v: number | null) => (v === null ? null : -v);
  const grossSales = value(m.grossSales);
  const discounts = value(m.discounts);
  const refunds = value(m.refunds);
  const tax = m.taxInPrices ? value(m.taxInPrices) : 0;
  const netSales = plus([grossSales, less(discounts), less(refunds), less(tax)]);
  const productCosts = value(add(m.cogsUnit, m.cogsCustom));
  const shippingCharged = value(m.shippingCharged);
  const shippingCost = value(m.shippingCost);
  const paymentFees = value(add(m.paymentFeesActual, m.paymentFeesEstimated));
  const otherOrderCosts = m.otherCostsUnknown > 0 ? null : round(Object.values(m.otherCosts).reduce((a, b) => a + b, 0));
  const missing = [
    ...(row.gaps.unreadableLines > 0 ? ['LINE_NOT_READABLE'] : []),
    ...(m.taxInPrices && ((grossSales === null && row.gaps.unreadableLines === 0) || shippingCharged === null) ? ['TAX_NOT_READ'] : []),
    ...(row.gaps.refundsWithoutProduct > 0 ? ['REFUND_WITHOUT_PRODUCT'] : []),
    ...(productCosts === null ? ['PRODUCT_COST'] : []),
    ...(shippingCharged === null && !m.taxInPrices ? ['SHIPPING_CHARGE'] : []),
    ...(shippingCost === null ? ['SHIPPING_COST'] : []),
    ...(paymentFees === null ? ['PAYMENT_FEE'] : []),
    ...(otherOrderCosts === null ? ['OTHER_COST'] : []),
  ];
  return {
    orderId: row.orderId, date: row.date,
    amounts: {
      grossSales, discounts, refunds, ...(m.taxInPrices ? { taxInPrices: tax } : {}), netSales, productCosts, shippingCharged, shippingCost, paymentFees, otherOrderCosts,
      profit: plus([netSales, less(productCosts), shippingCharged, less(shippingCost), less(paymentFees), less(otherOrderCosts)]),
    },
    missing, returnNotChecked: row.returnLossUnknown, delivery: row.delivery,
  };
}

export const PNL_ORDER_FILTERS = ['all', 'missing', 'loss', 'refunded'] as const;
export const PNL_ORDER_SORTS = ['date', 'netSales', 'profit'] as const;

/** The orders a screen asked for. An order without the figure it is sorted by comes last, whichever way the list runs. */
export function selectOrders(orders: PnlOrder[], query: { show: (typeof PNL_ORDER_FILTERS)[number]; sort: (typeof PNL_ORDER_SORTS)[number]; direction: 'asc' | 'desc' }): PnlOrder[] {
  const kept = orders.filter((o) =>
    query.show === 'missing' ? o.missing.length > 0 || o.returnNotChecked
    : query.show === 'loss' ? o.amounts.profit != null && o.amounts.profit < 0
    : query.show === 'refunded' ? o.amounts.refunds !== 0
    : true);
  const way = query.direction === 'asc' ? 1 : -1;
  const { sort } = query;
  return kept.sort((a, b) => {
    let by: number;
    if (sort === 'date') by = a.date.localeCompare(b.date) * way;
    else {
      const x = a.amounts[sort] ?? null;
      const y = b.amounts[sort] ?? null;
      by = x === null || y === null ? Number(x === null) - Number(y === null) : (x - y) * way;
    }
    return by || b.date.localeCompare(a.date) || a.orderId.localeCompare(b.orderId);
  });
}

/** What the orders add up to, one figure per column. Null when one order's figure is not known. */
export function orderTotals(orders: PnlOrder[]): Partial<Record<PnlOrderAmount, number | null>> {
  const totals: Partial<Record<PnlOrderAmount, number | null>> = {};
  const withTax = orders.some((o) => 'taxInPrices' in o.amounts);
  for (const key of PNL_ORDER_AMOUNTS) {
    if (key === 'taxInPrices' && !withTax) continue;
    totals[key] = orders.some((o) => o.amounts[key] === null) ? null : round(orders.reduce((sum, o) => sum + (o.amounts[key] ?? 0), 0));
  }
  return totals;
}
