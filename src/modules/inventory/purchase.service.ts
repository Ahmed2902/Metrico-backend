import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { landedUnitCosts } from '../costs/index.js';
import {
  canChangeStatus,
  extraCosts,
  balanceRuleOf,
  followPurchase,
  lastKnownTotal,
  leftOutAfterEdit,
  isOpen,
  lineCost,
  MAX_OPEN_PURCHASES,
  mergePayments,
  paymentsDifference,
  paymentsFromTerms,
  purchaseTotal,
  supplierKeyOf,
  typedPayment,
  type PurchaseDates,
  type SupplierTermsValue,
} from './purchase.model.js';
import { stockAtEndOf } from './stock-at-end.js';
import { StockPurchaseRepository, type PurchaseArrival, type PurchaseChange, type PurchaseLineRow, type PurchaseRow, type SupplierSources } from './purchase.repository.js';
import { MAX_PURCHASE_TOTAL, type PurchaseCostsInput, type PurchaseCreateInput, type PurchaseListQuery, type PurchasePaymentsInput, type PurchaseStatusInput, type PurchaseUpdateInput, type SupplierTermsInput } from './purchase.schema.js';

/** True when it arrived and the cost of at least one product of the shop follows from it. */
export const setsProductCost = (row: PurchaseRow): boolean => row.costsFrom !== null && landedUnitCosts(row).some((cost, i) => cost !== null && row.lines[i]!.variantId !== null);

/** False when no price can make it set a cost: it was cancelled, arrived before stock orders did this, or has no product of the shop. */
export const canSetProductCost = (row: PurchaseRow): boolean => row.status !== 'CANCELLED' && (row.status !== 'RECEIVED' || row.costsFrom !== null) && row.lines.some((line) => line.variantId !== null);

/** A purchase as the API answers it. */
export function purchaseView(row: PurchaseRow) {
  const landed = landedUnitCosts(row);
  return {
    id: row.id,
    supplierName: row.supplierName,
    status: row.status,
    orderDate: row.orderDate,
    expectedArrivalDate: row.expectedArrivalDate,
    receivedDate: row.receivedDate,
    notes: row.notes,
    vatAmount: row.vatAmount,
    freightAmount: row.freightAmount,
    customsAmount: row.customsAmount,
    currency: row.currencyCode,
    /** `landedUnitCost`: one unit with its share of the freight and customs. Null: not known. */
    lines: row.lines.map((l, i) => ({ ...l, lineCost: lineCost(l), landedUnitCost: landed[i]! })),
    goodsTotal: purchaseTotal(row.lines),
    total: purchaseTotal(row.lines, row),
    /** It arrived, and its prices are the product cost from its received date on. */
    setsProductCost: setsProductCost(row),
    canSetProductCost: canSetProductCost(row),
    payments: row.payments.map((p) => ({ id: p.id, label: p.label, dueDate: p.dueDate, amount: p.amount, paidDate: p.paidDate, fromTerms: p.fromTerms })),
    paymentsDifference: paymentsDifference(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
export type PurchaseView = ReturnType<typeof purchaseView>;

/** How many variants each supplier has, by the planning rule: the variant's supplier, else its product's, else the store default. */
export function countVariantsBySupplier(sources: SupplierSources): Map<string, { supplierName: string; variants: number }> {
  const out = new Map<string, { supplierName: string; variants: number }>();
  const add = (supplierName: string, variants: number) => {
    const key = supplierKeyOf(supplierName);
    if (key === null) return;
    const entry = out.get(key) ?? { supplierName: supplierName.trim(), variants: 0 };
    entry.variants += variants;
    out.set(key, entry);
  };
  let counted = 0;
  const own = new Map<string, number>();
  for (const o of sources.overrides) {
    if (o.variantId === null) continue;
    add(o.supplierName, 1);
    counted += 1;
    if (o.variantProductId) own.set(o.variantProductId, (own.get(o.variantProductId) ?? 0) + 1);
  }
  for (const o of sources.overrides) {
    if (o.productId === null) continue;
    const rest = Math.max(0, (sources.variantsByProduct.get(o.productId) ?? 0) - (own.get(o.productId) ?? 0));
    add(o.supplierName, rest);
    counted += rest;
  }
  if (sources.defaultSupplier !== null) add(sources.defaultSupplier, Math.max(0, sources.totalVariants - counted));
  return out;
}

const notFound = () => new AppError('Purchase not found', 404, 'PURCHASE_NOT_FOUND');
const datesOf = (row: PurchaseDates): PurchaseDates => ({ orderDate: row.orderDate, expectedArrivalDate: row.expectedArrivalDate, receivedDate: row.receivedDate });

/** Stock purchases and supplier terms: Metrico-owned records. Nothing here changes Shopify, its stock or a supplier. */
export class StockPurchaseService {
  constructor(
    private readonly repository: StockPurchaseRepository = new StockPurchaseRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly stockAtEnd: typeof stockAtEndOf = stockAtEndOf,
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return { currency: store.currencyCode, timeZone: store.ianaTimezone, today: storeDate(this.now(), store.ianaTimezone) };
  }

  /** Its prices become the product cost from the day it arrived, averaged with the stock of the evening before. */
  private async arrival(storeId: string, timeZone: string, date: string, lines: ReadonlyArray<{ variantId: string | null }>): Promise<PurchaseArrival> {
    const variantIds = [...new Set(lines.flatMap((l) => (l.variantId ? [l.variantId] : [])))];
    const stockBefore = variantIds.length === 0 ? new Map<string, number>() : await this.stockAtEnd(storeId, timeZone, variantIds, addDateDays(date, -1));
    return { costsFrom: dateWindow(date, date, timeZone).instantFrom, recordedAt: this.now(), stockBefore };
  }

  private notAfterToday(date: string, today: string, what: string) {
    if (date > today) throw new AppError(`The ${what} date cannot be after today (${today})`, 400, 'PURCHASE_DATE_IN_FUTURE');
  }

  private async checkVariants(storeId: string, lines: ReadonlyArray<{ variantId: string | null }>) {
    const ids = [...new Set(lines.flatMap((l) => (l.variantId ? [l.variantId] : [])))];
    const owned = await this.repository.ownedVariantIds(storeId, ids);
    if (ids.some((id) => !owned.has(id))) throw new AppError('Some variants are not in this store', 404, 'PURCHASE_VARIANT_NOT_FOUND');
  }

  // --- suppliers --------------------------------------------------------------------------------------------------

  /** Every supplier named in planning or with saved terms. */
  async suppliers(storeId: string) {
    await this.store(storeId);
    const [sources, terms] = await Promise.all([this.repository.supplierSources(storeId), this.repository.terms(storeId)]);
    const byKey = countVariantsBySupplier(sources);
    const keys = [...new Set([...byKey.keys(), ...terms.keys()])];
    return {
      suppliers: keys
        .map((key) => ({ supplierName: terms.get(key)?.supplierName ?? byKey.get(key)!.supplierName, terms: terms.get(key) ?? null, variants: byKey.get(key)?.variants ?? 0 }))
        .sort((a, b) => a.supplierName.localeCompare(b.supplierName)),
    };
  }

  async saveTerms(storeId: string, userId: string | null, input: SupplierTermsInput): Promise<SupplierTermsValue> {
    await this.store(storeId);
    return this.repository.saveTerms(storeId, userId, supplierKeyOf(input.supplierName)!, input);
  }

  // --- purchases --------------------------------------------------------------------------------------------------

  async list(storeId: string, query: PurchaseListQuery) {
    const { currency } = await this.store(storeId);
    const { total, rows } = await this.repository.list(storeId, query);
    return { currency, items: rows.map(purchaseView), pagination: { page: query.page, limit: query.limit, total } };
  }

  async get(storeId: string, id: string): Promise<PurchaseView> {
    const row = await this.repository.find(storeId, id);
    if (!row) throw notFound();
    return purchaseView(row);
  }

  /** `created` is false when this request was already handled: the first purchase is answered, whatever the repeat says. */
  async create(storeId: string, userId: string | null, input: PurchaseCreateInput): Promise<{ purchase: PurchaseView; created: boolean }> {
    if (input.clientRequestId) {
      const existing = await this.repository.findByRequest(storeId, input.clientRequestId);
      if (existing) return { purchase: purchaseView(existing), created: false };
    }
    const { currency, today, timeZone } = await this.store(storeId);
    if (input.status !== 'PLANNED') this.notAfterToday(input.orderDate, today, 'order');
    const receivedDate = input.status === 'RECEIVED' ? (input.receivedDate ?? input.orderDate) : null;
    if (receivedDate !== null) {
      this.notAfterToday(receivedDate, today, 'received');
      if (receivedDate < input.orderDate) throw new AppError('The received date must not be before the order date', 400, 'PURCHASE_RECEIVED_BEFORE_ORDER');
    }
    for (const payment of input.payments ?? []) if (payment.paidDate) this.notAfterToday(payment.paidDate, today, 'paid');
    const total = purchaseTotal(input.lines, input);
    this.vatFits(input.vatAmount ?? null, total);
    await this.checkVariants(storeId, input.lines);
    const supplierKey = supplierKeyOf(input.supplierName);
    const dates: PurchaseDates = { orderDate: input.orderDate, expectedArrivalDate: input.expectedArrivalDate, receivedDate };
    const terms = input.payments || supplierKey === null ? null : await this.repository.termsFor(storeId, supplierKey);
    const payments = input.payments ? input.payments.map(typedPayment) : paymentsFromTerms(terms, total, dates, extraCosts(input));
    const result = await this.repository.create(storeId, {
      clientRequestId: input.clientRequestId ?? null,
      supplierKey,
      supplierName: input.supplierName,
      status: input.status,
      receivedDate,
      orderDate: input.orderDate,
      expectedArrivalDate: input.expectedArrivalDate,
      notes: input.notes || null,
      vatAmount: input.vatAmount ?? null,
      freightAmount: input.freightAmount ?? null,
      customsAmount: input.customsAmount ?? null,
      arrival: receivedDate === null ? null : await this.arrival(storeId, timeZone, receivedDate, input.lines),
      currencyCode: currency,
      createdByUserId: userId,
      paymentsDeclined: input.payments?.length === 0,
      balanceRule: terms === null ? null : balanceRuleOf(terms),
      lines: input.lines,
      payments,
    });
    if (!result) throw new AppError(`This store already has ${MAX_OPEN_PURCHASES} planned or ordered purchases. Mark some received or cancelled first`, 409, 'PURCHASE_LIMIT_REACHED');
    return { purchase: purchaseView(result.row), created: result.created };
  }

  private async change(storeId: string, id: string, decide: (current: PurchaseRow) => PurchaseChange): Promise<PurchaseView> {
    const row = await this.repository.change(storeId, id, decide);
    if (!row) throw notFound();
    return purchaseView(row);
  }

  /** The payments after the merchant sent a list, and what they leave out of the total. */
  private editPayments(current: PurchaseRow, sent: PurchasePaymentsInput['payments'], total: number | null, dates: PurchaseDates) {
    const merged = mergePayments(current.payments, sent);
    if ('problem' in merged) {
      throw merged.problem === 'PAID_PAYMENT'
        ? new AppError('A paid payment cannot be changed or removed. Mark it unpaid first', 409, 'PURCHASE_PAYMENT_PAID')
        : new AppError('A payment in the list is not on this purchase, or is there twice', 400, 'PURCHASE_PAYMENT_UNKNOWN');
    }
    const leftOut = leftOutAfterEdit({ stored: current.payments, edited: merged.payments, plan: current.plan, totalBefore: purchaseTotal(current.lines, current), total, dates });
    // With the total unknown, the payments still add up to the last one that was known.
    const followed = total ?? (current.payments.length > 0 ? lastKnownTotal(current.payments, current.plan) : null);
    return { payments: followPurchase(merged.payments, followed, dates, { ...current.plan, leftOut }), header: { paymentsDeclined: sent.length === 0, paymentsLeftOut: leftOut } };
  }

  async update(storeId: string, id: string, input: PurchaseUpdateInput): Promise<PurchaseView> {
    const { today } = await this.store(storeId);
    await this.checkVariants(storeId, input.lines);
    const lines: PurchaseLineRow[] = input.lines;
    return this.change(storeId, id, (current) => {
      if (!isOpen(current.status)) throw new AppError('A received or cancelled purchase can no longer be edited, only its payments', 409, 'PURCHASE_CLOSED');
      if (current.status === 'ORDERED') this.notAfterToday(input.orderDate, today, 'order');
      const extra = { freightAmount: input.freightAmount === undefined ? current.freightAmount : input.freightAmount, customsAmount: input.customsAmount === undefined ? current.customsAmount : input.customsAmount };
      const total = purchaseTotal(lines, extra);
      current = { ...current, plan: { ...current.plan, extra: extraCosts(extra) } };
      const vatAmount = input.vatAmount === undefined ? current.vatAmount : input.vatAmount;
      this.vatFits(vatAmount, total);
      const dates: PurchaseDates = { orderDate: input.orderDate, expectedArrivalDate: input.expectedArrivalDate, receivedDate: current.receivedDate };
      const edited = input.payments ? this.editPayments(current, input.payments, total, dates) : { payments: followPurchase(current.payments, total, dates, current.plan), header: {} };
      return {
        header: { supplierKey: supplierKeyOf(input.supplierName), supplierName: input.supplierName, orderDate: input.orderDate, expectedArrivalDate: input.expectedArrivalDate, notes: input.notes || null, vatAmount, ...extra, ...edited.header },
        lines,
        payments: edited.payments,
      };
    });
  }

  /** The payments alone. Also on a received purchase, because a supplier is often paid after the goods arrive. */
  async updatePayments(storeId: string, id: string, input: PurchasePaymentsInput): Promise<PurchaseView> {
    await this.store(storeId);
    return this.change(storeId, id, (current) => {
      if (current.status === 'CANCELLED') throw new AppError('The payments of a cancelled purchase can no longer be edited', 409, 'PURCHASE_CLOSED');
      return this.editPayments(current, input.payments, purchaseTotal(current.lines, current), datesOf(current));
    });
  }

  /** VAT is never more than what the goods cost. An unknown cost says nothing. */
  private vatFits(vatAmount: number | null, total: number | null) {
    if (vatAmount !== null && total !== null && vatAmount > total) throw new AppError('The VAT cannot be more than the total of the purchase', 400, 'PURCHASE_VAT_TOO_HIGH');
  }

  /** The VAT on the invoice, also of a received purchase: invoices often come after the goods. */
  async setVat(storeId: string, id: string, vatAmount: number | null): Promise<PurchaseView> {
    return this.change(storeId, id, (current) => {
      if (current.status === 'CANCELLED') throw new AppError('A cancelled purchase has no VAT', 409, 'PURCHASE_CLOSED');
      this.vatFits(vatAmount, purchaseTotal(current.lines, current));
      return { header: { vatAmount } };
    });
  }

  /** Freight, customs and prices, also once it has arrived: those bills often come after the goods. What the products cost follows. */
  async setCosts(storeId: string, id: string, input: PurchaseCostsInput): Promise<PurchaseView> {
    return this.change(storeId, id, (current) => {
      if (current.status === 'CANCELLED') throw new AppError('The costs of a cancelled purchase can no longer be edited', 409, 'PURCHASE_CLOSED');
      const prices = input.prices ?? [];
      if (prices.some((p) => p.line >= current.lines.length)) throw new AppError('A price is for a line this purchase does not have', 400, 'PURCHASE_LINE_NOT_FOUND');
      const price = new Map(prices.map((p) => [p.line, p.unitCost]));
      const lines = current.lines.map((l, i) => (price.has(i) ? { ...l, unitCost: price.get(i)! } : l));
      const extra = { freightAmount: input.freightAmount === undefined ? current.freightAmount : input.freightAmount, customsAmount: input.customsAmount === undefined ? current.customsAmount : input.customsAmount };
      const total = purchaseTotal(lines, extra);
      if (total !== null && total > MAX_PURCHASE_TOTAL) throw new AppError('The total of the purchase is too large', 400, 'VALIDATION_ERROR');
      this.vatFits(current.vatAmount, total);
      return { header: extra, ...(prices.length > 0 ? { prices } : {}), payments: followPurchase(current.payments, total, datesOf(current), { ...current.plan, extra: extraCosts(extra) }) };
    });
  }

  /** The details the merchant wrote, also of a purchase that is received or cancelled. */
  async setNotes(storeId: string, id: string, notes: string | null): Promise<PurchaseView> {
    return this.change(storeId, id, () => ({ header: { notes: notes || null } }));
  }

  /** Purchases ordered in a period or with a payment due or made in it. With `late` also those with an older payment that is still not paid. */
  touching(storeId: string, from: string, to: string, late: boolean): Promise<PurchaseRow[]> {
    return this.repository.touching(storeId, from, to, late);
  }

  received(storeId: string, from: string, to: string): Promise<PurchaseRow[]> {
    return this.repository.received(storeId, from, to);
  }

  async setStatus(storeId: string, id: string, input: PurchaseStatusInput): Promise<PurchaseView> {
    const { today, timeZone } = await this.store(storeId);
    const date = input.date ?? today;
    if (input.status === 'ORDERED') this.notAfterToday(date, today, 'order');
    if (input.status === 'RECEIVED') this.notAfterToday(date, today, 'received');
    const lines = input.status === 'RECEIVED' ? (await this.repository.find(storeId, id))?.lines : undefined;
    const arrival = lines ? await this.arrival(storeId, timeZone, date, lines) : undefined;
    return this.change(storeId, id, (current) => {
      if (!canChangeStatus(current.status, input.status)) throw new AppError(`A purchase that is ${current.status.toLowerCase()} cannot become ${input.status.toLowerCase()}`, 409, 'PURCHASE_STATUS_NOT_ALLOWED');
      if (input.status === 'CANCELLED') return { header: { status: 'CANCELLED' } };
      const dates = datesOf(current);
      if (input.status === 'ORDERED') {
        if (dates.expectedArrivalDate !== null && dates.expectedArrivalDate < date) throw new AppError('The expected arrival date is before the order date. Change it first', 400, 'PURCHASE_ARRIVAL_BEFORE_ORDER');
        dates.orderDate = date;
      } else {
        if (current.status === 'ORDERED' && date < dates.orderDate) throw new AppError('The received date must not be before the order date', 400, 'PURCHASE_RECEIVED_BEFORE_ORDER');
        dates.receivedDate = date;
        // A plan received without being marked ordered: its planned order date cannot be later than the day it arrived.
        if (dates.orderDate > date) dates.orderDate = date;
      }
      return { header: { status: input.status, orderDate: dates.orderDate, receivedDate: dates.receivedDate }, ...(arrival ? { arrival } : {}), payments: followPurchase(current.payments, purchaseTotal(current.lines, current), dates, current.plan) };
    });
  }

  /** Marks one payment paid, or unpaid with null. Allowed on a closed purchase too. */
  async setPaid(storeId: string, id: string, paymentId: string, paidDate: string | null): Promise<PurchaseView> {
    const { today } = await this.store(storeId);
    if (paidDate !== null) this.notAfterToday(paidDate, today, 'paid');
    return this.change(storeId, id, (current) => {
      if (!current.payments.some((p) => p.id === paymentId)) throw new AppError('Payment not found', 404, 'PURCHASE_PAYMENT_NOT_FOUND');
      const payments = current.payments.map((p) => (p.id === paymentId ? { ...p, paidDate } : p));
      // A payment that is unpaid again follows the purchase again, which may have changed since.
      return { payments: followPurchase(payments, purchaseTotal(current.lines, current), datesOf(current), current.plan) };
    });
  }

  // --- for the cash forecast and the findings ----------------------------------------------------------------------

  /**
   * Planned and ordered purchases, plus received ones not fully paid or without known payments, with every payment. Cancelled ones are never here.
   * `paymentsDeclined` tells "nothing to pay" from "not known what to pay"; `lacksPaymentPlan` reads it.
   */
  outstanding(storeId: string): Promise<PurchaseRow[]> {
    return this.repository.outstanding(storeId);
  }

  /** Supplier payments made after a day, also on purchases that are fully paid or cancelled and so no longer outstanding. */
  paidSince(storeId: string, after: string, today: string) {
    return this.repository.paidBetween(storeId, after, today);
  }

  hasAny(storeId: string): Promise<boolean> {
    return this.repository.hasAny(storeId);
  }

  /** Saved terms by supplier key (see `supplierKeyOf`). */
  supplierTerms(storeId: string): Promise<Map<string, SupplierTermsValue>> {
    return this.repository.terms(storeId);
  }
}

export const stockPurchaseService = new StockPurchaseService();
