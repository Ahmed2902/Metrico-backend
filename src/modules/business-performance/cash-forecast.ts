/**
 * The cash forecast: money in and out of the merchant's account, week by week (Sunday to Saturday, the first week starts
 * today). Pure: no database, no clock. Cash, not profit: product cost is not here, stock payments are.
 *
 * - An order placed up to today is money already owed. Orders from tomorrow on are the recent daily pace. The order date
 *   separates the two, so nothing is counted twice.
 * - An order's own costs (shipping, fees) leave on the day its money is paid out, once.
 * - A part that is not known makes its line null for that week, and with it the totals, the net and every later balance.
 *   Amounts are rounded only on the way out.
 */
import { addDateDays, startOfReportingWeek } from '../../lib/store-dates.js';
import { dailyPace, PACE_CONFIG } from './month-pace.js';

/** The pace is the average of this many completed days. */
/** Ads are read every day. When they were not for longer than this, the spend of the days since is not guessed from the days before. */
export const MAX_AD_SYNC_GAP_DAYS = 3;
export const CASH_PACE_DAYS = PACE_CONFIG.weekdayHistoryDays;

/**
 * What the courier says about a cash on delivery order. Null: no courier covers it. NO_PARCEL_YET: a courier is connected and
 * no parcel is linked to the order.
 */
export type CashDelivery = { state: 'DELIVERED' | 'NOT_COLLECTED'; date: string | null } | { state: 'ON_THE_WAY' | 'NO_PARCEL_YET' } | null;

/** A cost of an order that is not known: the courier's delivery fee, the courier's return fee, the merchant's own shipping cost, or anything else. */
export type UnknownCost = 'COURIER_SHIPPING' | 'COURIER_RETURN' | 'SHIPPING' | 'OTHER';

/** One counted order, dated in the store timezone. Amounts are in the store currency. */
export interface CashOrder {
  date: string;
  /** Null: how it was paid is not known. */
  method: 'COD' | 'CARD' | null;
  /** All the customer pays, before refunds. */
  receipt: number | null;
  /** Refunds already paid back on it. A card payout comes in less these. */
  refunded: number;
  /** Shipping, return shipping, payment fees and other per-order costs. No product cost. */
  costs: number | null;
  /** Why `costs` is null. Left out: not one of the courier's fees. */
  unknownCosts?: readonly UnknownCost[];
  delivery: CashDelivery;
}

export interface CashStockPayment {
  purchaseId: string | null;
  supplierName: string | null;
  label: string;
  dueDate: string;
  /** Null: in a currency that could not be converted. */
  amount: number | null;
  suggested: boolean;
}

/** One payment of an expense that is still to be made (AHM-324). `once` and `kind` decide its line. */
export interface CashExpense {
  expenseId: string;
  name: string;
  kind: 'EXPENSE' | 'CASH_ONLY';
  once: boolean;
  dueDate: string;
  /** Null: in a currency that could not be converted. */
  amount: number | null;
  status: string;
}

type ByDate = (date: string) => number | null;

export interface CashForecastInput {
  today: string;
  /** Weeks to answer, the part-week that starts today included. */
  weeks: number;
  /** Cash today. Null: no balance was entered, or it could not be converted. */
  opening: number | null;
  lowCashLevel: number | null;
  delays: { cod: number | null; card: number | null };
  /** With a courier: the share of cash on delivery orders whose cash is collected, and the days to deliver. Null: no courier. */
  collection: { rate: number | null; transitDays: number | null } | null;
  /** The store's first order. Days before it are not history. */
  firstOrderDate: string | null;
  /** Orders placed up to today that are in the pace window or can still be paid out. Null: too many to read. */
  orders: readonly CashOrder[] | null;
  /** Actual refunds and ad spend per completed day, 0 on a day without any. */
  refundsOn: ByDate;
  adSpendOn: ByDate;
  /** The last full day the ad accounts were read for. Null: never. Left out: every day is known, or there are no ad accounts. */
  adSpendThrough?: string | null | undefined;
  adSpendChangePercent: number;
  /** Booked costs per day, today and later. */
  fixedCostsOn: ByDate;
  oneOffsOn: ByDate;
  stock: readonly CashStockPayment[];
  /** Payments of expenses, whole on their day. Left out: expenses are switched off, and the answer has no field for them. */
  expenses?: readonly CashExpense[] | undefined;
}

const LINES = ['cod', 'card', 'adSpend', 'stock', 'shippingAndFees', 'refunds', 'fixedCosts', 'oneOffs', 'cashOnly'] as const;
type CashLine = (typeof LINES)[number];

/** `|| 0` turns -0 into 0. */
const round = (value: number) => Math.round(value * 100) / 100 || 0;
const out = (value: number | null) => (value === null ? null : round(value));
const plus = (values: Array<number | null>): number | null => (values.some((v) => v === null) ? null : (values as number[]).reduce((s, v) => s + v, 0));
const later = (a: string, b: string) => (a > b ? a : b);

interface PaceDay {
  date: string;
  cod: number | null;
  card: number | null;
  codCosts: number | null;
  cardCosts: number | null;
  adSpend: number | null;
  refunds: number | null;
}

/** The completed days the pace is read from: the last 28, from the store's first order on. */
export function paceDates(today: string, firstOrderDate: string | null): string[] {
  if (firstOrderDate === null) return [];
  const dates: string[] = [];
  for (let d = later(addDateDays(today, -CASH_PACE_DAYS), firstOrderDate); d < today; d = addDateDays(d, 1)) dates.push(d);
  return dates;
}

export function cashForecast(input: CashForecastInput) {
  const { today, delays, collection } = input;
  const tomorrow = addDateDays(today, 1);
  const spans: Array<{ from: string; to: string }> = [{ from: today, to: addDateDays(startOfReportingWeek(today), 6) }];
  while (spans.length < input.weeks) {
    const from = addDateDays(spans[spans.length - 1]!.to, 1);
    spans.push({ from, to: addDateDays(from, 6) });
  }
  const end = spans[spans.length - 1]!.to;
  const weekOf = new Map<string, number>();
  spans.forEach((span, i) => {
    for (let d = span.from; d <= span.to; d = addDateDays(d, 1)) weekOf.set(d, i);
  });

  const cells = spans.map(() => Object.fromEntries(LINES.map((line) => [line, 0])) as Record<CashLine, number | null>);
  /** Adds one amount on its day. A day before today is past, and one after the last week is not shown. */
  const add = (line: CashLine, date: string, amount: number | null) => {
    const cell = cells[weekOf.get(date) ?? -1];
    if (cell) cell[line] = amount === null || cell[line] === null ? null : cell[line] + amount;
  };
  const unknownEveryWeek = (...lines: CashLine[]) => cells.forEach((cell) => lines.forEach((line) => (cell[line] = null)));

  // --- what is known about the orders ---
  const orders = input.orders ?? [];
  const dates = paceDates(today, input.firstOrderDate);
  const historyKnown = dates.length >= PACE_CONFIG.minDays;
  const inPace = (order: CashOrder) => dates.length > 0 && order.date >= dates[0]! && order.date < today;
  const withoutMethod = orders.filter((o) => o.method === null && o.receipt !== 0).length;
  const used = { cod: orders.some((o) => o.method === 'COD'), card: orders.some((o) => o.method === 'CARD') };
  const transitDays = collection === null ? 0 : collection.rate === 0 ? (collection.transitDays ?? 0) : collection.transitDays;
  const rate = collection === null ? 1 : collection.rate;
  const gaps = {
    tooManyOrders: input.orders === null,
    salesHistory: input.orders !== null && !historyKnown,
    ordersWithoutMethod: withoutMethod,
    codDelay: used.cod && delays.cod === null,
    cardDelay: used.card && delays.card === null,
    deliveryRate: used.cod && (rate === null || transitDays === null),
    ordersWithoutTotal: 0,
    /** Orders with a cost that is not known, by which cost. One order can be in more than one. */
    ordersWithoutCosts: { COURIER_SHIPPING: 0, COURIER_RETURN: 0, SHIPPING: 0, OTHER: 0 } satisfies Record<UnknownCost, number>,
    adSpend: false,
    refunds: false,
  };
  const ordersUnknown = gaps.tooManyOrders || gaps.salesHistory || withoutMethod > 0;
  const codKnown = !ordersUnknown && !gaps.codDelay && !gaps.deliveryRate;
  const cardKnown = !ordersUnknown && !gaps.cardDelay;
  if (!codKnown) unknownEveryWeek('cod', 'shippingAndFees');
  if (!cardKnown) unknownEveryWeek('card', 'shippingAndFees');

  // --- the recent daily pace ---
  const byDate = new Map<string, PaceDay>(dates.map((date) => [date, { date, cod: 0, card: 0, codCosts: 0, cardCosts: 0, adSpend: input.adSpendOn(date), refunds: input.refundsOn(date) }]));
  for (const order of orders) {
    const day = byDate.get(order.date);
    if (!day || order.method === null) continue;
    if (order.method === 'COD') {
      day.cod = plus([day.cod, order.receipt]);
      day.codCosts = plus([day.codCosts, order.costs]);
    } else {
      day.card = plus([day.card, order.receipt]);
      day.cardCosts = plus([day.cardCosts, order.costs]);
    }
  }
  const history = [...byDate.values()];
  const paceOf = (value: (day: PaceDay) => number | null) => (historyKnown ? dailyPace(history, history, value) : null);

  // --- orders still to come ---
  const adFactor = 1 + input.adSpendChangePercent / 100;
  // A day the ad accounts were not read for yet is not a day without spend: it is left out of the pace.
  const through = input.adSpendThrough === undefined ? today : input.adSpendThrough;
  const adDays = history.filter((d) => through !== null && d.date <= through);
  const adsRead = through !== null && addDateDays(through, MAX_AD_SYNC_GAP_DAYS + 1) >= today && adDays.length >= PACE_CONFIG.minDays;
  const adPace = historyKnown && adsRead ? dailyPace(adDays, adDays, (d) => d.adSpend) : null;
  const refundPace = paceOf((d) => d.refunds);
  // Stopping every ad costs nothing, whatever was spent before.
  gaps.adSpend = historyKnown && adFactor !== 0 && adPace === null;
  gaps.refunds = historyKnown && refundPace === null;
  const pace = { cod: paceOf((d) => d.cod), codCosts: paceOf((d) => d.codCosts), card: paceOf((d) => d.card), cardCosts: paceOf((d) => d.cardCosts) };
  for (let date = tomorrow; date <= end; date = addDateDays(date, 1)) {
    add('adSpend', date, adFactor === 0 ? 0 : adPace && adPace(date) * adFactor);
    add('refunds', date, refundPace && refundPace(date));
    if (codKnown && used.cod) {
      const payout = addDateDays(date, transitDays! + delays.cod!);
      add('cod', payout, pace.cod && pace.cod(date) * rate!);
      add('shippingAndFees', payout, pace.codCosts && pace.codCosts(date));
    }
    if (cardKnown && used.card) {
      const payout = addDateDays(date, delays.card!);
      add('card', payout, pace.card && pace.card(date));
      add('shippingAndFees', payout, pace.cardCosts && pace.cardCosts(date));
    }
  }

  // --- orders already placed, not paid out yet ---
  for (const order of orders) {
    let matters = inPace(order);
    const pay = (line: 'cod' | 'card', date: string, amount: number | null) => {
      add(line, date, amount);
      add('shippingAndFees', date, order.costs);
      if (date >= today) matters = true;
    };
    if (order.method === 'CARD' && cardKnown) pay('card', addDateDays(order.date, delays.card!), order.receipt === null ? null : order.receipt - order.refunded);
    if (order.method === 'COD' && codKnown) {
      const { delivery } = order;
      if (delivery?.state === 'DELIVERED' && delivery.date === null) {
        // Delivered on a day the courier did not give: the money comes by today + the delay, in a week nobody can name.
        const until = addDateDays(today, delays.cod!);
        spans.forEach((span, i) => {
          if (span.from <= until) cells[i]!.cod = cells[i]!.shippingAndFees = null;
        });
        matters = true;
      } else if (delivery?.state === 'DELIVERED') pay('cod', addDateDays(delivery.date!, delays.cod!), order.receipt);
      else if (delivery?.state === 'NOT_COLLECTED') pay('cod', addDateDays(delivery.date ?? addDateDays(order.date, transitDays!), delays.cod!), 0);
      else if (delivery !== null && collection !== null) {
        // A parcel that is late can still come from today on. Without a parcel only the usual days count: an old order with
        // none linked was most likely delivered and paid out long ago, so it is not expected again.
        const usual = addDateDays(order.date, transitDays!);
        pay('cod', addDateDays(delivery.state === 'ON_THE_WAY' ? later(today, usual) : usual, delays.cod!), order.receipt === null ? null : order.receipt * rate!);
      }
      else pay('cod', addDateDays(order.date, delays.cod!), order.receipt);
    }
    if (matters && order.method !== null && order.receipt === null) gaps.ordersWithoutTotal += 1;
    if (matters && order.method !== null && order.costs === null) for (const cost of order.unknownCosts ?? (['OTHER'] as const)) gaps.ordersWithoutCosts[cost] += 1;
  }

  // --- booked costs and supplier payments, from today on ---
  for (let date = today; date <= end; date = addDateDays(date, 1)) {
    add('fixedCosts', date, input.fixedCostsOn(date));
    add('oneOffs', date, input.oneOffsOn(date));
  }
  const payments = spans.map(() => [] as Array<CashStockPayment & { amount: number }>);
  const beyond = { count: 0, amount: 0 as number | null };
  const notConverted: CashStockPayment[] = [];
  for (const payment of input.stock) {
    // A payment that is late is still to be paid: it counts now.
    const date = later(today, payment.dueDate);
    if (date > end) {
      beyond.count += 1;
      beyond.amount = plus([beyond.amount, payment.amount]);
      continue;
    }
    add('stock', date, payment.amount);
    if (payment.amount === null) notConverted.push(payment);
    else payments[weekOf.get(date)!]!.push({ ...payment, amount: round(payment.amount) });
  }

  const expensePayments = spans.map(() => [] as Array<Omit<CashExpense, 'once'>>);
  for (const { once, ...payment } of input.expenses ?? []) {
    const date = later(today, payment.dueDate);
    if (date > end) continue;
    add(payment.kind === 'CASH_ONLY' ? 'cashOnly' : once ? 'oneOffs' : 'fixedCosts', date, payment.amount);
    expensePayments[weekOf.get(date)!]!.push({ ...payment, amount: out(payment.amount) });
  }

  // --- week by week ---
  let balance = input.opening;
  const weeks = spans.map((span, i) => {
    const cell = cells[i]!;
    const totalIn = plus([cell.cod, cell.card]);
    const totalOut = plus([cell.adSpend, cell.stock, cell.shippingAndFees, cell.refunds, cell.fixedCosts, cell.oneOffs, cell.cashOnly]);
    const net = totalIn === null || totalOut === null ? null : totalIn - totalOut;
    const opening = balance;
    balance = plus([opening, net]);
    return {
      from: span.from,
      to: span.to,
      opening: out(opening),
      closing: out(balance),
      in: { cod: out(cell.cod), card: out(cell.card), total: out(totalIn) },
      out: { adSpend: out(cell.adSpend), stock: out(cell.stock), shippingAndFees: out(cell.shippingAndFees), refunds: out(cell.refunds), fixedCosts: out(cell.fixedCosts), oneOffs: out(cell.oneOffs), ...(input.expenses ? { cashOnly: out(cell.cashOnly) } : {}), total: out(totalOut) },
      net: out(net),
      stockPayments: payments[i]!.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.amount - a.amount),
      ...(input.expenses ? { expensePayments: expensePayments[i]!.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name)) } : {}),
    };
  });
  return { weeks, end, ...judge(weeks, input.lowCashLevel), gaps, beyond, notConverted, paceDays: dates.length, paceKnown: historyKnown, used };
}

export type CashWeek = ReturnType<typeof cashForecast>['weeks'][number];
export type CashGaps = ReturnType<typeof cashForecast>['gaps'];
export type CashWarningState = 'OK' | 'BELOW_LEVEL' | 'BELOW_ZERO' | 'UNKNOWN';

/**
 * Whether cash goes below zero or below the merchant's own level, judged over the weeks that are known: a shortage in one of
 * them is a fact, also when a later week is not known. With no such week and one that is unknown, nothing can be said.
 */
export function judge(weeks: ReadonlyArray<{ from: string; closing: number | null }>, lowCashLevel: number | null): { lowest: { week: string; closing: number } | null; verdict: { state: CashWarningState; week: string | null; shortBy: number | null } } {
  const known = weeks.flatMap(({ from, closing }) => (closing === null ? [] : [{ week: from, closing }]));
  let lowest = known[0] ?? null;
  for (const week of known) if (week.closing < lowest!.closing) lowest = week;
  const limit = lowest !== null && lowest.closing < 0 ? 0 : lowCashLevel;
  if (lowest !== null && limit !== null && lowest.closing < limit)
    return { lowest, verdict: { state: lowest.closing < 0 ? 'BELOW_ZERO' : 'BELOW_LEVEL', week: known.find((w) => w.closing < limit)!.week, shortBy: round(limit - lowest.closing) } };
  if (lowest === null || known.length < weeks.length) return { lowest: null, verdict: { state: 'UNKNOWN', week: null, shortBy: null } };
  return { lowest, verdict: { state: 'OK', week: null, shortBy: null } };
}
