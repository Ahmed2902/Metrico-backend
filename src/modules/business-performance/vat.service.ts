import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { dateWindow, storeDate } from '../../lib/store-dates.js';
import { minorDigits, operatingCostService } from '../costs/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { convertPurchaseAmount, purchaseTotal, stockPurchaseService, type PurchaseConverter, type StockPurchaseService } from '../inventory/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { MONTH_CLOSING_FLAG } from './month-closing.js';
import { MonthClosingRepository } from './month-closing.repository.js';
import { monthRanges } from './profit-and-loss.js';
import { VAT_REPORT_FLAG, vatByRate, vatDifference, vatPaidItems, vatPaidTotal, type VatCollected, type VatPaidItem } from './vat.js';
import { VatRepository, type StoredVatInvoice } from './vat.repository.js';

const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-03');
const day = z
  .string()
  .regex(/^20\d{2}-\d{2}-\d{2}$/, 'Use a date such as 2026-03-15')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date');

export const vatQuerySchema = z.object({ month: month.optional() });
export const vatMonthsQuerySchema = z.object({ from: month.optional(), to: month.optional() });
export const vatInvoiceSchema = z
  .object({ clientRequestId: z.uuid().optional(), date: day, name: z.string().trim().min(1).max(120), vatAmount: z.number().finite().positive().max(1_000_000_000) })
  .strict();
export const vatInvoiceParamsSchema = z.object({ id: z.uuid() });
export const vatBackSchema = z.object({ getsVatBack: z.boolean().nullable() }).strict();
export type VatInvoiceInput = z.infer<typeof vatInvoiceSchema>;

export const VAT_MAX_MONTHS = 12;
const monthIndex = (value: string) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5)) - 1;
const monthAt = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

/** Bills Metrico never sees, so their VAT is only here when the merchant adds it by hand. */
const NOT_INCLUDED = ['AD_PLATFORMS', 'COURIER', 'PAYMENT_COMPANIES', 'CUSTOMS'] as const;

interface Scope {
  currency: string;
  timeZone: string;
  today: string;
  digits: number;
  unit: number;
  firstMonth: string;
  currentMonth: string;
}

/** The VAT page (AHM-330, docs/VAT.md). Reads what is stored; no provider is called, and no figure is a tax return. */
export class VatService {
  constructor(
    private readonly repository: Pick<VatRepository, 'collected' | 'orders' | 'invoices' | 'addInvoice' | 'removeInvoice' | 'getsVatBack' | 'setGetsVatBack'> = new VatRepository(),
    private readonly store: Pick<BusinessPerformanceRepository, 'storeSettings' | 'firstOrderAt'> = new BusinessPerformanceRepository(),
    private readonly costs: Pick<typeof operatingCostService, 'bills'> = operatingCostService,
    private readonly purchases: Pick<StockPurchaseService, 'received'> = stockPurchaseService,
    private readonly closings: Pick<MonthClosingRepository, 'inForce'> = new MonthClosingRepository(),
    private readonly flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService,
    private readonly convert: PurchaseConverter = convertPurchaseAmount,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async scope(storeId: string): Promise<Scope> {
    if (!(await this.flags.isEnabledOrThrow(storeId, VAT_REPORT_FLAG))) throw new AppError('The VAT page is not switched on for this store', 404, 'VAT_REPORT_NOT_ENABLED');
    const store = await this.store.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const { currencyCode: currency, ianaTimezone: timeZone } = store;
    const today = storeDate(this.now(), timeZone);
    const first = await this.store.firstOrderAt(storeId);
    const digits = minorDigits(currency);
    return { currency, timeZone, today, digits, unit: 10 ** digits, currentMonth: today.slice(0, 7), firstMonth: first ? storeDate(first, timeZone).slice(0, 7) : today.slice(0, 7) };
  }

  private pick(scope: Scope, asked: string | undefined): string {
    const picked = asked ?? scope.currentMonth;
    if (picked < scope.firstMonth || picked > scope.currentMonth) throw new AppError(`Pick a month from ${scope.firstMonth} to ${scope.currentMonth}`, 400, 'VAT_BAD_MONTH');
    return picked;
  }

  private async collected(storeId: string, scope: Scope, of: string): Promise<VatCollected & { otherCurrencyOrders: number }> {
    const { range } = monthRanges(of, scope.today);
    const window = dateWindow(range.from, range.to, scope.timeZone);
    const { vat, orders, unread, otherCurrency } = await this.repository.collected(storeId, scope.currency, window.instantFrom, window.instantTo);
    const knownAmount = Math.round(vat * scope.unit) / scope.unit;
    return { amount: unread > 0 ? null : knownAmount, knownAmount, orders, unreadOrders: unread, otherCurrencyOrders: otherCurrency };
  }

  /** Everything with VAT on it that was bought in a range, in the store currency. */
  private async bought(storeId: string, scope: Scope, range: { from: string; to: string }): Promise<VatPaidItem[]> {
    const toStore = async (amount: number | null, currency: string, date: string) => {
      const converted = amount === null ? null : await this.convert(amount, currency, scope.currency, date);
      return converted === null ? null : Math.round(converted * scope.unit) / scope.unit;
    };
    const [bills, received, invoices] = await Promise.all([this.costs.bills(storeId, range), this.purchases.received(storeId, range.from, range.to), this.repository.invoices(storeId, range.from, range.to)]);
    return vatPaidItems(
      {
        bills,
        purchases: await Promise.all(received.map(async (p) => ({
          id: p.id, name: p.supplierName, date: p.receivedDate!, said: p.vatAmount !== null,
          amount: await toStore(purchaseTotal(p.lines), p.currencyCode, p.receivedDate!),
          vat: await toStore(p.vatAmount, p.currencyCode, p.receivedDate!),
        }))),
        invoices: await Promise.all(invoices.map(async (i) => ({ id: i.id, name: i.name, date: i.date, vat: await toStore(i.vatAmount, i.currencyCode, i.date) }))),
      },
      scope.unit,
    );
  }

  /** One month: VAT collected and per rate, VAT paid with everything behind it, and the difference. */
  async read(storeId: string, query: z.infer<typeof vatQuerySchema> = {}) {
    const scope = await this.scope(storeId);
    const picked = this.pick(scope, query.month);
    const { range, complete } = monthRanges(picked, scope.today);
    const window = dateWindow(range.from, range.to, scope.timeZone);
    const [collected, orders, items, closing, getsVatBack] = await Promise.all([
      this.collected(storeId, scope, picked),
      this.repository.orders(storeId, scope.currency, window.instantFrom, window.instantTo),
      this.bought(storeId, scope, range),
      this.closing(storeId, scope, picked),
      this.repository.getsVatBack(storeId),
    ]);
    const paid = vatPaidTotal(items, scope.unit);
    const of = (...sources: Array<VatPaidItem['source']>) => {
      const own = items.filter((item) => sources.includes(item.source));
      return { knownAmount: vatPaidTotal(own, scope.unit).knownAmount, items: own.sort((a, b) => Number(b.missing !== null) - Number(a.missing !== null) || (b.vat ?? 0) - (a.vat ?? 0) || (b.amount ?? 0) - (a.amount ?? 0)) };
    };
    return {
      month: picked, currency: scope.currency, timezone: scope.timeZone, firstMonth: scope.firstMonth, currentMonth: scope.currentMonth, range, complete,
      /** Null: the merchant has not said. The fees of couriers and payment companies then count in profit as they were reported. */
      getsVatBack,
      /** `byRate` null: too many orders to split. The total does not need the split. */
      collected: { ...collected, byRate: orders && vatByRate(orders, scope.digits) },
      paid: { ...paid, expenses: of('EXPENSE', 'OLD_MONTHLY_COST', 'OLD_ONE_OFF_COST'), purchases: of('PURCHASE'), invoices: of('INVOICE'), notIncluded: NOT_INCLUDED },
      difference: vatDifference(collected, paid, scope.unit),
      closing: closing && { ...closing, changed: closing.collected !== null && collected.amount !== null && closing.collected !== collected.amount },
    };
  }

  /** What the profit and loss of a closed month said about the VAT collected. The page itself always shows now. */
  private async closing(storeId: string, scope: Scope, of: string): Promise<{ closedAt: string; collected: number | null } | null> {
    if (!(await this.flags.isEnabledOrThrow(storeId, MONTH_CLOSING_FLAG))) return null;
    const row = (await this.closings.inForce(storeId, [of])).get(of);
    if (!row || row.currencyCode !== scope.currency) return null;
    return { closedAt: row.closedAt.toISOString(), collected: row.figures.lines.find((line) => line.key === 'taxCollected')?.amount ?? null };
  }

  /** Up to twelve months side by side with their sum, for a return that covers more than one month. */
  async months(storeId: string, query: z.infer<typeof vatMonthsQuerySchema> = {}) {
    const scope = await this.scope(storeId);
    const last = monthIndex(this.pick(scope, query.to));
    const asked = query.from ? monthIndex(query.from) : last - 5;
    if (asked > last) throw new AppError('The first month must not be after the last one', 400, 'VAT_BAD_MONTH');
    if (last - asked >= VAT_MAX_MONTHS) throw new AppError(`Pick at most ${VAT_MAX_MONTHS} months`, 400, 'VAT_TOO_MANY_MONTHS');
    const first = Math.max(asked, monthIndex(scope.firstMonth));
    const list = Array.from({ length: last - first + 1 }, (_, i) => monthAt(first + i));
    const read = async (of: string) => {
      const { range, complete } = monthRanges(of, scope.today);
      const [collected, items] = await Promise.all([this.collected(storeId, scope, of), this.bought(storeId, scope, range)]);
      const paid = vatPaidTotal(items, scope.unit);
      return { month: of, complete, collected, paid, difference: vatDifference(collected, paid, scope.unit) };
    };
    // One at a time: a year must not take every database connection.
    const rows: Array<Awaited<ReturnType<typeof read>>> = [];
    for (const of of list) rows.push(await read(of));
    const sum = (values: Array<number | null>) => (values.includes(null) ? null : Math.round(values.reduce<number>((a, b) => a + b!, 0) * scope.unit) / scope.unit);
    const side = (key: 'collected' | 'paid') => ({ amount: sum(rows.map((r) => r[key].amount)), knownAmount: sum(rows.map((r) => r[key].knownAmount))! });
    return {
      currency: scope.currency, timezone: scope.timeZone, firstMonth: scope.firstMonth, currentMonth: scope.currentMonth, months: rows,
      total: { collected: side('collected'), paid: side('paid'), difference: sum(rows.map((r) => r.difference)) },
    };
  }

  async setGetsVatBack(storeId: string, input: z.infer<typeof vatBackSchema>) {
    await this.scope(storeId);
    await this.repository.setGetsVatBack(storeId, input.getsVatBack);
    return input;
  }

  /** The VAT on an invoice Metrico has no other record of, in the store currency. */
  async addInvoice(storeId: string, userId: string | null, input: VatInvoiceInput): Promise<{ invoice: Omit<StoredVatInvoice, 'currencyCode'> & { currency: string }; created: boolean }> {
    const scope = await this.scope(storeId);
    if (input.date > scope.today) throw new AppError('The date must not be after today', 400, 'VAT_INVOICE_IN_FUTURE');
    const vatAmount = Math.round(input.vatAmount * scope.unit) / scope.unit;
    if (vatAmount <= 0) throw new AppError('The VAT is too small for this currency', 400, 'VAT_INVOICE_TOO_SMALL');
    const saved = await this.repository.addInvoice(storeId, userId, { clientRequestId: input.clientRequestId ?? null, date: input.date, name: input.name, vatAmount, currencyCode: scope.currency });
    if (!saved) throw new AppError('This store has too many VAT invoices', 409, 'VAT_INVOICE_LIMIT_REACHED');
    const { currencyCode, ...invoice } = saved.invoice;
    return { invoice: { ...invoice, currency: currencyCode }, created: saved.created };
  }

  async removeInvoice(storeId: string, userId: string | null, id: string): Promise<{ removed: true }> {
    await this.scope(storeId);
    if (!(await this.repository.removeInvoice(storeId, userId, id, this.now()))) throw new AppError('That invoice was not found', 404, 'VAT_INVOICE_NOT_FOUND');
    return { removed: true };
  }
}
export const vatService = new VatService();
