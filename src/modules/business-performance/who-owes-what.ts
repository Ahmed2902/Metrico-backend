/**
 * Who owes the business money and what the business owes, today (AHM-330, docs/WHO_OWES_WHAT.md). Pure: no database, no clock.
 *
 * No connected source says when a payout reached the bank. So money at a courier or a payment company is worked out in one of two
 * ways: up to its usual payout day, or, once the merchant says "paid up to this day", everything after that day. How an order was
 * paid, and what it brings in, are the rules of `cash-orders.ts`.
 */
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { cashOrderOf, paymentMethodOf, type CashOrderRow } from './cash-orders.js';

export const WHO_OWES_WHAT_FLAG = 'who-owes-what';
export const COD_PARTY = 'cod';
/** Paid online, but nothing says through which company. */
export const ONLINE_PARTY = 'online';
/** A parcel is taken to arrive within this many days, and an order without a parcel is waited for this long. */
export const TRANSIT_DAYS = 60;
/** The furthest back "paid up to" is counted from. */
export const MAX_LOOKBACK_DAYS = 180;

export interface OwedOrderRow extends CashOrderRow {
  name: string;
  isB2B: boolean;
  gatewayNames: Record<string, string>;
}
export interface OwedOrder {
  orderId: string;
  name: string;
  orderDate: string;
  /** The day the money was collected: delivery for cash on delivery, the order for the rest. Null: not collected yet, or not known. */
  date: string | null;
  amount: number | null;
  state: 'EXPECTED' | 'LATE' | 'OWED' | 'NOT_COLLECTED_YET' | 'UNPAID' | 'PAID_IN_PART' | 'AUTHORISED';
  expectedOn: string | null;
}
export interface Sum {
  /** Null when a part is not known. `knownAmount` is then what is. */
  amount: number | null;
  knownAmount: number;
  orders: number;
  unknownOrders: number;
}
export type PartyReason = 'PAYOUT_DAYS_NOT_SET' | 'PAID_UP_TO_TOO_OLD' | 'TOO_MANY_ORDERS' | 'ORDER_AMOUNT_UNKNOWN';
export interface PayoutParty extends Sum {
  key: string;
  kind: 'COURIER' | 'PAYMENT_COMPANY';
  name: string;
  /** Orders are assumed delivered: no courier is connected. */
  assumed: boolean;
  basis: 'PAID_UP_TO' | 'PAYOUT_DAYS' | null;
  paidUpTo: string | null;
  payoutDays: number | null;
  reason: PartyReason | null;
  /** Past the usual payout day. Null: the payout days are not set, or nothing was marked as paid, so late cannot be seen. */
  late: Sum | null;
  /** Cash on delivery that is not collected yet. Not part of the amount. */
  notCollectedYet: Sum | null;
  expected: Array<{ date: string; amount: number }>;
  rows: OwedOrder[];
}

const COMPANY = /paymob|kashier/;
/** The customer pays the merchant directly, or with something that is no new money. No company holds it. */
const DIRECT = /^(manual|manual_payment|cash|money_order|gift_card|store_credit|shopify_store_credit|exchange_credit)$|(^|_)(bank_(deposit|transfer)|wire_transfer|instapay)(_|$)/;
export const isDirectPayment = (key: string) => !COMPANY.test(key) && DIRECT.test(key);

const UNPAID: Record<string, OwedOrder['state']> = { PENDING: 'UNPAID', PARTIALLY_PAID: 'PAID_IN_PART', AUTHORIZED: 'AUTHORISED' };
export const UNPAID_STATUSES = Object.keys(UNPAID);

export function sumOf(rows: ReadonlyArray<{ amount: number | null }>, unit: number): Sum {
  const known = rows.filter((row) => row.amount !== null);
  const knownAmount = known.reduce((sum, row) => sum + Math.round(row.amount! * unit), 0) / unit;
  const unknownOrders = rows.length - known.length;
  return { amount: unknownOrders > 0 ? null : knownAmount, knownAmount, orders: rows.length, unknownOrders };
}

export interface PayoutContext {
  today: string;
  currency: string;
  timeZone: string;
  unit: number;
  courier: { name: string; connectedSince: Date } | null;
  paidThroughGateway: ReadonlySet<string>;
  delays: { cod: number | null; card: number | null };
  paidUpTo: ReadonlyMap<string, string>;
  truncated: boolean;
}

/** The first order day that has to be read, from what is owed by each party. */
export function readFrom(today: string, context: Pick<PayoutContext, 'delays' | 'paidUpTo'> & { courier: boolean }): string {
  const cod = context.courier ? TRANSIT_DAYS : 0;
  let days = Math.max(TRANSIT_DAYS, (context.delays.cod ?? 0) + cod, context.delays.card ?? 0);
  for (const [party, date] of context.paidUpTo) days = Math.max(days, Math.round((Date.parse(today) - Date.parse(date)) / 86_400_000) + (party === COD_PARTY ? cod : 0));
  return addDateDays(today, -Math.min(days, MAX_LOOKBACK_DAYS + TRANSIT_DAYS));
}

/** Money customers already paid, still at the courier or a payment company. `unclear` counts recent orders that do not say how, or to whom, they were paid. */
export function payoutParties(orders: readonly OwedOrderRow[], context: PayoutContext): { parties: PayoutParty[]; unclear: number } {
  const { today, unit, courier } = context;
  const found = new Map<string, { name: string; rows: OwedOrder[] }>();
  const party = (key: string, name: string) => found.get(key) ?? found.set(key, { name, rows: [] }).get(key)!;
  const codName = courier?.name ?? 'Cash on delivery';
  const recent = addDateDays(today, -Math.max(context.delays.cod ?? 0, context.delays.card ?? 0, 30));
  const tooOldFor = addDateDays(today, -MAX_LOOKBACK_DAYS);
  let unclear = 0;

  for (const row of orders) {
    const orderDate = storeDate(row.createdAt, context.timeZone);
    const cash = cashOrderOf(row, { date: orderDate, costs: 0, returnShipping: 0 }, { ...context, connectedSince: courier?.connectedSince ?? null });
    if (cash === null || cash.receipt === 0) continue;
    if (cash.method === null) {
      if (cash.delivery?.state !== 'NOT_COLLECTED' && orderDate >= recent) unclear += 1;
      continue;
    }
    const base = { orderId: row.orderId, name: row.name, orderDate };

    if (cash.method === 'COD') {
      const { delivery } = cash;
      if (delivery !== null && delivery.state === 'NOT_COLLECTED') continue;
      const to = party(COD_PARTY, codName);
      if (delivery !== null && !('date' in delivery)) {
        if (orderDate >= addDateDays(today, -TRANSIT_DAYS)) to.rows.push({ ...base, date: null, amount: cash.receipt, state: 'NOT_COLLECTED_YET', expectedOn: null });
        continue;
      }
      place(to.rows, { ...base, date: delivery === null ? orderDate : delivery.date, amount: cash.receipt }, context.delays.cod, context.paidUpTo.get(COD_PARTY) ?? null);
      continue;
    }

    const companies = row.gatewayKeys.filter((key) => !isDirectPayment(key));
    if (row.gatewayKeys.length > 0 && companies.length === 0) continue;
    if (companies.length > 1) {
      if (orderDate >= recent) unclear += 1;
      continue;
    }
    const key = companies[0] ?? ONLINE_PARTY;
    const to = party(key, companies[0] ? (row.gatewayNames[key] ?? key) : 'Online payments');
    // Part of it was a gift card or a transfer, and Shopify does not say how much. A refund is taken off the payout.
    const amount = cash.receipt === null || row.gatewayKeys.length > 1 ? null : cash.receipt - cash.refunded;
    if (amount === 0) continue;
    place(to.rows, { ...base, date: orderDate, amount }, context.delays.card, context.paidUpTo.get(key) ?? null);
  }

  function place(rows: OwedOrder[], order: Omit<OwedOrder, 'state' | 'expectedOn'>, delay: number | null, paidUpTo: string | null) {
    const { date } = order;
    const expectedOn = date === null || delay === null ? null : addDateDays(date, delay);
    // Delivered on a day the courier does not say: it cannot be told whether it was paid out.
    if (date === null) {
      if (order.orderDate >= recent) rows.push({ ...order, amount: null, state: 'OWED', expectedOn });
      return;
    }
    if (paidUpTo !== null) {
      if (date > (paidUpTo < tooOldFor ? tooOldFor : paidUpTo)) rows.push({ ...order, state: expectedOn === null ? 'OWED' : expectedOn < today ? 'LATE' : 'EXPECTED', expectedOn });
    } else if (expectedOn === null) rows.push({ ...order, state: 'OWED', expectedOn });
    else if (expectedOn >= today) rows.push({ ...order, state: 'EXPECTED', expectedOn });
  }

  const parties = [...found].map(([key, { name, rows }]): PayoutParty => {
    const cod = key === COD_PARTY;
    const payoutDays = cod ? context.delays.cod : context.delays.card;
    const paidUpTo = context.paidUpTo.get(key) ?? null;
    const basis = paidUpTo !== null ? 'PAID_UP_TO' : payoutDays !== null ? 'PAYOUT_DAYS' : null;
    const owed = basis === null ? [] : rows.filter((row) => row.state !== 'NOT_COLLECTED_YET');
    const sum = sumOf(owed, unit);
    const reason: PartyReason | null = context.truncated ? 'TOO_MANY_ORDERS' : basis === null ? 'PAYOUT_DAYS_NOT_SET' : paidUpTo !== null && paidUpTo < tooOldFor ? 'PAID_UP_TO_TOO_OLD' : sum.unknownOrders > 0 ? 'ORDER_AMOUNT_UNKNOWN' : null;
    const days = new Map<string, number>();
    for (const row of owed) if (row.state === 'EXPECTED' && row.amount !== null) days.set(row.expectedOn!, (days.get(row.expectedOn!) ?? 0) + Math.round(row.amount * unit));
    const waiting = rows.filter((row) => row.state === 'NOT_COLLECTED_YET');
    return {
      key, kind: cod ? 'COURIER' : 'PAYMENT_COMPANY', name, assumed: cod && courier === null, basis, paidUpTo, payoutDays,
      ...sum, amount: reason === null ? sum.amount : null, reason,
      late: paidUpTo === null || payoutDays === null ? null : sumOf(owed.filter((row) => row.state === 'LATE'), unit),
      notCollectedYet: cod && courier !== null ? sumOf(waiting, unit) : null,
      expected: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, amount]) => ({ date, amount: amount / unit })),
      rows: [...owed, ...waiting],
    };
  });
  parties.sort((a, b) => Number(b.kind === 'COURIER') - Number(a.kind === 'COURIER') || b.knownAmount - a.knownAmount || a.name.localeCompare(b.name));
  return { parties, unclear };
}

/**
 * Orders customers have not paid: a bank transfer that did not come, an order on account, a card that was authorised only. Cash on
 * delivery is never here. An order that does not say how it is to be paid is not either, unless it is a company order (B2B).
 */
export function unpaidByCustomers(orders: readonly OwedOrderRow[], context: Pick<PayoutContext, 'currency' | 'timeZone' | 'paidThroughGateway'>): OwedOrder[] {
  return orders.flatMap((row): OwedOrder[] => {
    const state = UNPAID[row.financialStatus?.toUpperCase() ?? ''];
    const method = paymentMethodOf(row, context.paidThroughGateway);
    if (!state || row.total === 0 || (method !== 'CARD' && !(method === null && row.gatewayKeys.length === 0 && row.isB2B))) return [];
    // A matched gateway payment says it was paid, whatever Shopify shows.
    if (context.paidThroughGateway.has(row.orderId)) return [];
    // The parcel came back or was cancelled: the customer does not have the goods.
    const parcels = row.shipments.filter((s) => !s.superseded && ['FORWARD', 'EXCHANGE', 'UNKNOWN'].includes(s.kind));
    if (parcels.length > 0 && parcels.every((s) => s.status === 'RETURNED' || s.status === 'CANCELLED')) return [];
    const orderDate = storeDate(row.createdAt, context.timeZone);
    return [{ orderId: row.orderId, name: row.name, orderDate, date: null, amount: state === 'PAID_IN_PART' ? null : row.total, state, expectedOn: null }];
  });
}

export interface SupplierBill {
  purchaseId: string;
  label: string;
  dueDate: string | null;
  amount: number | null;
  late: boolean;
}
export interface SupplierDebt {
  name: string | null;
  amount: number | null;
  knownAmount: number;
  lateAmount: number | null;
  /** Purchases whose payments were never entered: what is owed is not known. */
  purchasesWithoutPayments: number;
  bills: SupplierBill[];
}
export function supplierDebts(rows: ReadonlyArray<{ name: string | null; bill: SupplierBill | null }>, unit: number): SupplierDebt[] {
  const by = new Map<string, { name: string | null; bills: SupplierBill[]; without: number }>();
  for (const { name, bill } of rows) {
    const key = name?.trim().toLowerCase() ?? '';
    const to = by.get(key) ?? by.set(key, { name, bills: [], without: 0 }).get(key)!;
    if (bill) to.bills.push(bill);
    else to.without += 1;
  }
  return [...by.values()]
    .map(({ name, bills, without }) => {
      const all = sumOf(bills, unit);
      bills.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.purchaseId.localeCompare(b.purchaseId));
      return { name, amount: without > 0 ? null : all.amount, knownAmount: all.knownAmount, lateAmount: sumOf(bills.filter((b) => b.late), unit).amount, purchasesWithoutPayments: without, bills };
    })
    .sort((a, b) => b.knownAmount - a.knownAmount || (a.name ?? '').localeCompare(b.name ?? ''));
}
