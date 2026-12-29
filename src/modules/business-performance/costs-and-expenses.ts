import { adBill, effective, isPackaging, landedUnitCosts, vatOfBill, type AdVatRates, type DueExpense, type ValuedPayment } from '../costs/index.js';
import { canSetProductCost, lineCost, purchaseTotal, setsProductCost, type PurchaseRow } from '../inventory/index.js';
import { AD_PROVIDERS, type AdProvider, type Line, type Statement, type ValueState } from './money-statement.js';
import type { VatFees } from './vat.js';

/**
 * Everything a store pays for in one month, in one list (docs/COSTS_AND_EXPENSES.md). Pure: no reads, no clock.
 *
 * A row has two figures that differ on purpose. `inProfit` is what it puts into the profit of the month, and those add up to the costs
 * of the profit and loss. `month` is the money of its payments in the month. Stock that is bought is money now and a cost when it sells.
 */
export const COST_KINDS = ['STOCK', 'SALARY', 'RENT', 'UTILITIES', 'SOFTWARE', 'MARKETING', 'OTHER', 'NOT_A_COST', 'PRODUCT_COST', 'ADS', 'SHIPPING', 'PAYMENT_FEES', 'RETURNS', 'ORDER_COSTS', 'STOCK_LOSS'] as const;
export type CostKind = (typeof COST_KINDS)[number];
/** AUTOMATIC: Metrico works it out from orders, ads, the courier and the payment companies. Nobody types it. */
export type CostSource = 'EXPENSE' | 'SALARY' | 'STOCK_ORDER' | 'OLD_COST' | 'STOCK_LOSS' | 'AUTOMATIC';
export type CostPaymentStatus = 'PAID' | 'LATE' | 'DUE_SOON' | 'UPCOMING' | 'SKIPPED' | 'PLANNED';

export interface CostPayment {
  /** What the pay-it calls need: the expense and its period, or the purchase payment. */
  expenseId: string | null;
  periodStart: string | null;
  paymentId: string | null;
  /** For a salary: PAY, INCOME_TAX and so on. For stock: DEPOSIT, BALANCE, OTHER. */
  part: string | null;
  date: string;
  /** In the store currency, with VAT that comes on top. Null without an exchange rate. */
  amount: number | null;
  status: CostPaymentStatus;
  /** Taken as paid on its day, because its payments are not marked by hand. */
  paidAssumed: boolean;
  paidDate: string | null;
}
export interface CostVat {
  amount: number | null;
  percent: number | null;
  /** True: it came on top of what the merchant typed or the platform reports. Either way it is inside `amount` of the row. */
  onTop: boolean;
}
export interface CostRow {
  /** Unique in the list. */
  key: string;
  kind: CostKind;
  source: CostSource;
  /** The expense, salary, purchase or old cost to open. Null for AUTOMATIC. */
  id: string | null;
  name: string;
  /** The words of the merchant about it. */
  details: string | null;
  paidTo: string | null;
  /** The group the merchant put it in. */
  group: string | null;
  date: string | null;
  repeat: 'ONCE' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY' | null;
  /** The whole thing: a stock order in full, an expense or a salary for its payments in the month, an automatic one for the month so far. */
  amount: number | null;
  knownAmount: number;
  state: ValueState;
  inProfit: { amount: number | null; knownAmount: number };
  /** The money of its payments in the month. Null when Metrico does not see payments of it. */
  month: { total: number | null; paid: number; stillToPay: number; late: number; notConverted: number } | null;
  payments: CostPayment[];
  /** Null: no VAT on it, or nobody said (`vatSaid` false). */
  vat: CostVat | null;
  vatSaid: boolean;
  /** Stock orders only. */
  /** `lines`: `landedUnitCost` is one unit with its share of the freight and customs. In the currency of the order, not converted. */
  stock: { status: string; setsProductCost: boolean; canSetProductCost: boolean; units: number; lines: Array<{ title: string; units: number; unitCost: number | null; lineCost: number | null; landedUnitCost: number | null; variantId: string | null }>; freightAmount: number | null; customsAmount: number | null; expectedArrivalDate: string | null; receivedDate: string | null; currency: string } | null;
}

export interface CostItem {
  id: string;
  name: string;
  amount: number | null;
  knownAmount: number;
  kind: string;
  category: string;
  when: string;
  notes: string | null;
  old: boolean;
}

const KIND_OF_GROUP: Readonly<Record<string, CostKind>> = { SALARIES: 'SALARY', RENT: 'RENT', SOFTWARE: 'SOFTWARE', UTILITIES: 'UTILITIES', AGENCY: 'MARKETING' };
const kindOf = (group: DueExpense['group']): CostKind => KIND_OF_GROUP[group?.starterKey ?? ''] ?? (group?.category === 'MARKETING' ? 'MARKETING' : 'OTHER');
const stateOf = (amount: number | null, known: number): ValueState => (amount !== null ? 'KNOWN' : known === 0 ? 'UNKNOWN' : 'PARTIAL');
/** A plan is no money yet. */
function monthOf(payments: readonly CostPayment[], unit: number): NonNullable<CostRow['month']> {
  let [paid, open, late, notConverted] = [0, 0, 0, 0];
  for (const p of payments) {
    if (p.status === 'SKIPPED' || p.status === 'PLANNED') continue;
    if (p.amount === null) {
      notConverted += 1;
      continue;
    }
    const minor = Math.round(p.amount * unit);
    if (p.status === 'PAID') paid += minor;
    else open += minor;
    if (p.status === 'LATE') late += minor;
  }
  return { total: notConverted > 0 ? null : (paid + open) / unit, paid: paid / unit, stillToPay: open / unit, late: late / unit, notConverted };
}

const paymentOf = (p: ValuedPayment, part: string | null): CostPayment => ({
  expenseId: p.expense.id, periodStart: p.payment.periodStart, paymentId: null, part, date: p.payment.date, amount: p.toPay.storeAmount,
  status: p.status, paidAssumed: p.paidAssumed, paidDate: p.paid?.date ?? (p.status === 'PAID' ? p.payment.date : null),
});

/** Expenses and salaries. The parts of one salary are one row. */
export function expenseRows(due: readonly DueExpense[], items: ReadonlyMap<string, CostItem>, unit: number): CostRow[] {
  const together = new Map<string, DueExpense[]>();
  for (const one of due) {
    const key = one.expense.salaryId ? `salary:${one.expense.salaryId}` : `expense:${one.expense.id}`;
    together.set(key, [...(together.get(key) ?? []), one]);
  }
  const rows = [...together].map(([key, parts]): CostRow => {
    const main = parts.find((p) => p.expense.salaryPart === 'PAY') ?? parts[0]!;
    const { expense, group } = main;
    const salary = expense.salaryId;
    const payments = parts.flatMap((part) => part.payments.map((p) => paymentOf(p, part.expense.salaryPart))).sort((a, b) => a.date.localeCompare(b.date));
    const month = monthOf(payments, unit);
    const costs = parts.flatMap((p) => items.get(p.expense.id) ?? []);
    const inProfit = { amount: costs.some((c) => c.amount === null) ? null : sum(costs.map((c) => c.amount!)), knownAmount: sum(costs.map((c) => c.knownAmount)) };
    // Without a payment in the month there is still a share of its cost in it, as with a bill that is paid once a year.
    const amount = payments.length > 0 ? month.total : inProfit.amount;
    const knownAmount = payments.length > 0 ? sum([month.paid, month.stillToPay]) : inProfit.knownAmount;
    const percent = expense.vatPercent;
    const billed = main.payments.filter((p) => p.status !== 'SKIPPED').map((p) => effective(p).storeAmount);
    return {
      key, kind: expense.kind === 'CASH_ONLY' ? 'NOT_A_COST' : salary ? 'SALARY' : kindOf(group),
      source: salary ? 'SALARY' : 'EXPENSE', id: salary ?? expense.id, name: expense.name, details: expense.notes, paidTo: expense.paidTo, group: group?.name ?? null,
      date: payments.at(-1)?.date ?? null, repeat: expense.repeat, amount, knownAmount, state: stateOf(amount, knownAmount), inProfit, month, payments,
      vat: percent && billed.length > 0 ? { percent, onTop: expense.vatOnTop, amount: billed.includes(null) ? null : sum(billed.map((a) => vatOfBill(a!, percent, expense.vatOnTop, unit))) } : null,
      vatSaid: percent !== null, stock: null,
    };
  });
  // Paid in another month and no cost in the days of this one: nothing to show.
  return rows.filter((r) => r.payments.length > 0 || r.amount !== 0);
}

/** Costs typed before there were expenses. They have no payments: only what they put into profit is known. */
export const oldCostRows = (items: readonly CostItem[]): CostRow[] =>
  items.filter((item) => item.old).map((item) => ({
    key: `old:${item.id}`, kind: item.category === 'MARKETING' ? 'MARKETING' : 'OTHER', source: 'OLD_COST', id: item.id, name: item.name, details: item.notes, paidTo: null, group: null,
    date: item.kind === 'FIXED' ? null : item.when, repeat: item.kind === 'FIXED' ? 'MONTHLY' : 'ONCE', amount: item.amount, knownAmount: item.knownAmount, state: stateOf(item.amount, item.knownAmount),
    inProfit: { amount: item.amount, knownAmount: item.knownAmount }, month: null, payments: [], vat: null, vatSaid: false, stock: null,
  }));

/** Lost or damaged stock (docs/STOCK_LOSSES.md). It was paid for when it was bought, so it has no payment. */
export const stockLossRows = (items: readonly CostItem[]): CostRow[] =>
  items.filter((item) => item.category === 'STOCK_LOSS').map((item) => ({
    key: `loss:${item.id}`, kind: 'STOCK_LOSS', source: 'STOCK_LOSS', id: item.id, name: item.name, details: item.notes, paidTo: null, group: null, date: item.when, repeat: 'ONCE',
    amount: item.amount, knownAmount: item.knownAmount, state: stateOf(item.amount, item.knownAmount), inProfit: { amount: item.amount, knownAmount: item.knownAmount }, month: null, payments: [], vat: null, vatSaid: false, stock: null,
  }));

export interface CostWarning {
  /**
   * PACKAGING_COUNTED_TWICE: packaging is a cost of each order and an expense too, so the profit is too low.
   * PACKAGING_NOT_IN_PROFIT: packaging that was bought as stock is in no cost, so the profit is too high.
   */
  key: 'PACKAGING_COUNTED_TWICE' | 'PACKAGING_NOT_IN_PROFIT';
  /** The costs per piece or per order, and the rows of the list it is about. */
  items: string[];
  rows: Array<{ key: string; name: string }>;
}

/** Packaging is right in one place: a cost per order or per piece, or an expense. Boxes bought as stock are no product, so they never become the cost of one. */
export function packagingWarnings(rows: readonly CostRow[], itemNames: readonly string[]): CostWarning[] {
  const items = [...new Set(itemNames.filter(isPackaging))];
  const short = (list: readonly CostRow[]) => list.map(({ key, name }) => ({ key, name }));
  const expenses = rows.filter((r) => (r.source === 'EXPENSE' || r.source === 'OLD_COST') && r.kind !== 'NOT_A_COST' && r.inProfit.amount !== 0 && isPackaging(r.name));
  if (items.length > 0) return expenses.length > 0 ? [{ key: 'PACKAGING_COUNTED_TWICE', items, rows: short(expenses) }] : [];
  const boxes = rows.filter((r) => r.stock !== null && r.stock.status === 'RECEIVED' && r.stock.lines.some((l) => l.variantId === null && isPackaging(l.title)));
  return expenses.length === 0 && boxes.length > 0 ? [{ key: 'PACKAGING_NOT_IN_PROFIT', items: [], rows: short(boxes) }] : [];
}

/** "60 × Striped jeans", or that and how many more. */
export function stockName(lines: ReadonlyArray<{ title: string; units: number }>): string {
  const [first] = lines;
  if (!first) return 'Stock order';
  return `${first.units} × ${first.title}${lines.length > 1 ? ` and ${lines.length - 1} more` : ''}`;
}

/** One order from a supplier. `rate` is one unit of its currency in the store currency on a day, null when there is none. */
export async function stockRow(purchase: PurchaseRow, range: { from: string; to: string; late: boolean }, today: string, unit: number, convert: (amount: number, date: string) => Promise<number | null>): Promise<CostRow> {
  const money = async (amount: number | null, date: string) => {
    const converted = amount === null ? null : await convert(amount, date > today ? today : date);
    return converted === null ? null : Math.round(converted * unit) / unit;
  };
  const landed = landedUnitCosts(purchase);
  const planned = purchase.status === 'PLANNED';
  const payments: CostPayment[] = [];
  for (const p of purchase.payments) {
    const date = p.paidDate ?? p.dueDate;
    if (p.amount <= 0 || date === null || date > range.to || (purchase.status === 'CANCELLED' && p.paidDate === null)) continue;
    if (date < range.from && !(range.late && !planned && p.paidDate === null)) continue;
    const status: CostPaymentStatus = p.paidDate !== null ? 'PAID' : planned ? 'PLANNED' : date < today ? 'LATE' : daysAhead(today, date) <= 7 ? 'DUE_SOON' : 'UPCOMING';
    payments.push({ expenseId: null, periodStart: null, paymentId: p.id, part: p.label, date, amount: await money(p.amount, date), status, paidAssumed: false, paidDate: p.paidDate });
  }
  const amount = await money(purchaseTotal(purchase.lines, purchase), purchase.orderDate);
  const known = amount ?? (await money(purchaseTotal(purchase.lines.filter((l) => l.unitCost !== null), purchase), purchase.orderDate)) ?? 0;
  const vat = await money(purchase.vatAmount, purchase.receivedDate ?? purchase.orderDate);
  return {
    key: `stock:${purchase.id}`, kind: 'STOCK', source: 'STOCK_ORDER', id: purchase.id, name: stockName(purchase.lines), details: purchase.notes, paidTo: purchase.supplierName, group: null,
    date: purchase.orderDate, repeat: 'ONCE', amount, knownAmount: known, state: stateOf(amount, known),
    // It is a cost when the pieces are sold, in the row of the products sold.
    inProfit: { amount: 0, knownAmount: 0 }, month: monthOf(payments, unit), payments: payments.sort((a, b) => a.date.localeCompare(b.date)),
    vat: purchase.vatAmount ? { amount: vat, percent: null, onTop: false } : null, vatSaid: purchase.vatAmount !== null,
    stock: { status: purchase.status, setsProductCost: setsProductCost(purchase), canSetProductCost: canSetProductCost(purchase), units: purchase.lines.reduce((n, l) => n + l.units, 0), lines: purchase.lines.map((l, i) => ({ ...l, lineCost: lineCost(l), landedUnitCost: landed[i]! })), expectedArrivalDate: purchase.expectedArrivalDate, receivedDate: purchase.receivedDate, freightAmount: purchase.freightAmount, customsAmount: purchase.customsAmount, currency: purchase.currencyCode },
  };
}
const daysAhead = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const AD_NAME: Record<AdProvider, string> = { META: 'Meta ads', TIKTOK: 'TikTok ads', GOOGLE_ADS: 'Google ads' };

/** What Metrico works out itself. A line with nothing in it is left out, one that is not known is not. */
export function automaticRows(total: Statement, ads: { said: AdVatRates; cost: AdVatRates | null }, fees: readonly VatFees[], unit: number): CostRow[] {
  const row = (kind: CostKind, name: string, line: Pick<Line, 'amount' | 'knownAmount' | 'state'>, more: Partial<CostRow> = {}): CostRow => ({
    key: `auto:${kind}`, kind, source: 'AUTOMATIC', id: null, name, details: null, paidTo: null, group: null, date: null, repeat: null, amount: line.amount, knownAmount: line.knownAmount, state: line.state,
    inProfit: { amount: line.amount, knownAmount: line.knownAmount }, month: null, payments: [], vat: null, vatSaid: false, stock: null, ...more,
  });
  const feeVat = (own: boolean): Pick<CostRow, 'vat' | 'vatSaid'> => {
    const of = fees.filter((f) => (f.company === 'BOSTA') === own && f.bills > 0);
    const said = of.filter((f) => f.vat !== null);
    const amount = sum(said.map((f) => f.vat!));
    return { vatSaid: of.length > 0 && said.length === of.length, vat: amount > 0 ? { amount: of.some((f) => f.missing !== null) ? null : amount, percent: said.length === 1 ? said[0]!.vatPercent : null, onTop: false } : null };
  };
  const platforms = AD_PROVIDERS.flatMap((provider) => {
    const line = total.adSpend.byChannel[provider];
    const percent = ads.said.get(provider) ?? null;
    const with_ = (rates: AdVatRates | null) => ({ amount: line.amount === null ? null : adBill(line.amount, provider, rates ?? new Map()), knownAmount: adBill(line.knownAmount, provider, rates ?? new Map()) });
    if (line.state === 'KNOWN' && line.knownAmount === 0) return [];
    const billed = with_(ads.said);
    return [row('ADS', AD_NAME[provider], { ...billed, state: line.state }, { key: `auto:ADS:${provider}`, inProfit: with_(ads.cost), vatSaid: percent !== null, vat: percent ? { amount: line.amount === null ? null : Math.round((adBill(line.amount, provider, ads.said) - line.amount) * unit) / unit, percent, onTop: true } : null })];
  });
  const { cogs, shippingCost, paymentFees, returnLoss, otherCosts } = total.costs;
  return [
    row('PRODUCT_COST', 'Cost of the products sold', cogs),
    ...platforms,
    row('SHIPPING', 'Shipping and courier fees', shippingCost, feeVat(true)),
    row('PAYMENT_FEES', 'Payment and cash collection fees', paymentFees, feeVat(false)),
    row('RETURNS', 'Lost on returned goods', returnLoss),
    row('ORDER_COSTS', 'Other costs per order', otherCosts),
  ].filter((r) => r.state !== 'KNOWN' || r.knownAmount !== 0);
}

const sum = (values: readonly number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 1_000_000) / 1_000_000;

/** What needs a hand comes first, then the newest. What Metrico works out itself comes last. */
export function sortRows(rows: CostRow[]): CostRow[] {
  const place = (r: CostRow) => (r.payments.some((p) => p.status === 'LATE') ? 0 : r.payments.some((p) => p.status === 'DUE_SOON') ? 1 : r.source === 'AUTOMATIC' ? 3 : 2);
  return rows.sort((a, b) => place(a) - place(b) || (b.date ?? '').localeCompare(a.date ?? '') || (place(a) === 3 ? b.knownAmount - a.knownAmount : a.name.localeCompare(b.name)) || a.key.localeCompare(b.key));
}

export function totalsOf(rows: readonly CostRow[]) {
  const of = (some: readonly CostRow[]) => {
    const months = some.flatMap((r) => (r.month ? [r.month] : []));
    const known = { paid: sum(months.map((m) => m.paid)), stillToPay: sum(months.map((m) => m.stillToPay)), late: sum(months.map((m) => m.late)) };
    const profit = sum(some.map((r) => r.inProfit.knownAmount));
    return {
      inProfit: { amount: some.some((r) => r.inProfit.amount === null) ? null : profit, knownAmount: profit },
      /** Only what the merchant enters: stock, salaries and expenses. Ads and the fees companies take themselves have no payments here. */
      bills: { ...known, total: months.some((m) => m.total === null) ? null : sum([known.paid, known.stillToPay]), notConverted: months.reduce((n, m) => n + m.notConverted, 0) },
      planned: sum(some.flatMap((r) => r.payments.filter((p) => p.status === 'PLANNED').map((p) => p.amount ?? 0))),
      rows: some.length,
    };
  };
  return { ...of(rows), byKind: COST_KINDS.flatMap((kind) => { const own = rows.filter((r) => r.kind === kind); return own.length > 0 ? [{ kind, ...of(own) }] : []; }) };
}
