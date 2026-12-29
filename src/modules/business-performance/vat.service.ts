import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { dateWindow, storeDate } from '../../lib/store-dates.js';
import { costService, feeParts, minorDigits, operatingCostService, type CostService } from '../costs/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { convertPurchaseAmount, purchaseTotal, stockPurchaseService, type PurchaseConverter, type StockPurchaseService } from '../inventory/index.js';
import { moneyService, type MoneyService } from './money.service.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { MONTH_CLOSING_FLAG } from './month-closing.js';
import { MonthClosingRepository } from './month-closing.repository.js';
import { monthRanges } from './profit-and-loss.js';
import { VAT_REPORT_FLAG, vatByRate, vatDifference, vatPaidItems, vatPaidTotal, AD_COMPANIES, VAT_COMPANIES, vatCompanyIn, type AdCompany, type FeeCompany, type VatAds, type VatCollected, type VatFees, type VatPaidItem } from './vat.js';
import { VatRepository, type StoredVatInvoice } from './vat.repository.js';

const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-03');
const day = z
  .string()
  .regex(/^20\d{2}-\d{2}-\d{2}$/, 'Use a date such as 2026-03-15')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date');

export const vatQuerySchema = z.object({ month: month.optional() });
export const vatMonthsQuerySchema = z.object({ from: month.optional(), to: month.optional() });
export const vatInvoiceSchema = z
  .object({ clientRequestId: z.uuid().optional(), date: day, name: z.string().trim().min(1).max(120), vatAmount: z.number().finite().positive().max(1_000_000_000), covers: z.enum(VAT_COMPANIES).nullable().optional() })
  .strict();
export const vatInvoiceParamsSchema = z.object({ id: z.uuid() });
export const adVatSchema = z.object({ provider: z.enum(Object.keys(AD_COMPANIES) as [AdCompany, ...AdCompany[]]), vatPercent: z.number().min(0).max(100).multipleOf(0.01).nullable() }).strict();
export const productCostVatSchema = z.object({ vatPercent: z.number().min(0).max(100).multipleOf(0.01).nullable(), vatOnTop: z.boolean().default(false) }).strict();
export const vatBackSchema = z.object({ getsVatBack: z.boolean().nullable() }).strict();
export type VatInvoiceInput = z.infer<typeof vatInvoiceSchema>;

export const VAT_MAX_MONTHS = 12;
const monthIndex = (value: string) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5)) - 1;
const monthAt = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;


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
    private readonly repository: Pick<VatRepository, 'collected' | 'orders' | 'invoices' | 'addInvoice' | 'removeInvoice' | 'getsVatBack' | 'fees' | 'feeCompanies' | 'adVat' | 'setAdVat'> = new VatRepository(),
    private readonly store: Pick<BusinessPerformanceRepository, 'storeSettings' | 'firstOrderAt'> = new BusinessPerformanceRepository(),
    private readonly costs: Pick<typeof operatingCostService, 'bills'> = operatingCostService,
    private readonly purchases: Pick<StockPurchaseService, 'received'> = stockPurchaseService,
    private readonly closings: Pick<MonthClosingRepository, 'inForce'> = new MonthClosingRepository(),
    private readonly flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService,
    private readonly convert: PurchaseConverter = convertPurchaseAmount,
    private readonly now: () => Date = () => new Date(),
    private readonly money: Pick<MoneyService, 'saleIds' | 'adBills'> = moneyService,
    private readonly productCosts: Pick<CostService, 'unitCostVat' | 'setUnitCostVat' | 'setGetsVatBack'> = costService,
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

  /** `ids`: the sales of the month, as Money counts them. */
  private async collected(storeId: string, scope: Scope, of: string, ids: string[] | null): Promise<VatCollected & { otherCurrencyOrders: number }> {
    const { range } = monthRanges(of, scope.today);
    const window = dateWindow(range.from, range.to, scope.timeZone);
    const { vat, orders, unread, otherCurrency } = await this.repository.collected(storeId, scope.currency, window.instantFrom, window.instantTo, ids);
    const knownAmount = Math.round(vat * scope.unit) / scope.unit;
    return { amount: unread > 0 ? null : knownAmount, knownAmount, orders, unreadOrders: unread, otherCurrencyOrders: otherCurrency };
  }

  /** Everything with VAT on it that was bought in a range, in the store currency. */
  private async bought(storeId: string, scope: Scope, range: { from: string; to: string }): Promise<VatPaidItem[]> {
    const toStore = async (amount: number | null, currency: string, date: string) => {
      const converted = amount === null ? null : await this.convert(amount, currency, scope.currency, date);
      return converted === null ? null : Math.round(converted * scope.unit) / scope.unit;
    };
    const [bills, received, invoices, fees, ads] = await Promise.all([this.costs.bills(storeId, range), this.purchases.received(storeId, range.from, range.to), this.repository.invoices(storeId, range.from, range.to), this.fees(storeId, scope, range, toStore), this.ads(storeId, scope, range)]);
    return vatPaidItems(
      {
        bills,
        purchases: await Promise.all(received.map(async (p) => ({
          id: p.id, name: p.supplierName, date: p.receivedDate!, said: p.vatAmount !== null,
          amount: await toStore(purchaseTotal(p.lines, p), p.currencyCode, p.receivedDate!),
          vat: await toStore(p.vatAmount, p.currencyCode, p.receivedDate!),
        }))),
        invoices: await Promise.all(invoices.map(async (i) => ({ id: i.id, name: i.name, date: i.date, vat: await toStore(i.vatAmount, i.currencyCode, i.date), covers: i.covers }))),
        fees,
        ads,
      },
      scope.unit,
    );
  }

  /** What the ad platforms spent, with the VAT the merchant said they add to the bill. */
  private async ads(storeId: string, scope: Scope, range: { from: string; to: string }): Promise<VatAds[]> {
    const to = range.to > scope.today ? scope.today : range.to;
    const [bills, said] = await Promise.all([this.money.adBills(storeId, { from: range.from, to }), this.repository.adVat(storeId)]);
    return bills.map(({ provider, spend, complete }) => ({ company: provider, date: to, spend, complete, vatPercent: said.get(provider) ?? null }));
  }

  /** What the courier and the payment companies took themselves. One row per company. */
  private async fees(storeId: string, scope: Omit<Scope, 'firstMonth' | 'currentMonth'>, range: { from: string; to: string }, toStore: (amount: number, currency: string, date: string) => Promise<number | null>): Promise<VatFees[]> {
    const window = dateWindow(range.from, range.to, scope.timeZone);
    const [{ courier }, stored] = await Promise.all([this.repository.feeCompanies(storeId), this.repository.fees(storeId, window.instantFrom, window.instantTo)]);
    const date = range.to > scope.today ? scope.today : range.to;
    const byCompany = new Map<FeeCompany, VatFees>();
    for (const part of stored) {
      const own = part.company === 'BOSTA';
      const said = part.vat ?? { known: courier?.feeVat ? part.known : 0, amount: feeParts(part.fee, { vat: courier?.feeVat ?? null, percent: courier?.feeVatPercent ?? null }).vat ?? 0 };
      const [amount, vat] = part.currencyCode === null ? [null, null] : await Promise.all([toStore(part.fee, part.currencyCode, date), toStore(said.amount, part.currencyCode, date)]);
      // The most useful reason first: what the merchant can say, then what the company has not reported.
      const missing: VatFees['missing'] =
        part.known > said.known || (own && (!courier?.feeVat || (courier.codFeeIncluded === null && part.known < part.bills))) ? 'NOT_SAID' : part.known < part.bills || part.currencyCode === null ? 'FEE_NOT_KNOWN' : vat === null ? 'NO_EXCHANGE_RATE' : null;
      const row = byCompany.get(part.company);
      const add = (a: number | null, b: number | null) => (a === null || b === null ? (a ?? b) : Math.round((a + b) * scope.unit) / scope.unit);
      const shown = part.known === 0 ? null : amount;
      byCompany.set(part.company, {
        company: part.company, date, vatPercent: own ? (courier?.feeVatPercent ?? null) : null, vatOnTop: own && courier?.feeVat === 'ON_TOP',
        bills: (row?.bills ?? 0) + part.bills,
        amount: row ? add(row.amount, shown) : shown,
        vat: row ? add(row.vat, said.known === 0 ? null : vat) : said.known === 0 ? null : vat,
        missing: row?.missing ?? missing,
        unknownBills: (row?.unknownBills ?? 0) + (vat === null ? part.bills : part.bills - said.known),
      });
    }
    return [...byCompany.values()];
  }

  /** The VAT in what the courier and the payment companies took in a period, for the costs page. It does not need the VAT page. */
  async feeVat(storeId: string, range: { from: string; to: string }, store: { currencyCode: string; ianaTimezone: string }, today: string): Promise<VatFees[]> {
    const digits = minorDigits(store.currencyCode);
    const scope = { currency: store.currencyCode, timeZone: store.ianaTimezone, today, digits, unit: 10 ** digits };
    return this.fees(storeId, scope, range, async (amount, currency, date) => {
      const converted = await this.convert(amount, currency, scope.currency, date);
      return converted === null ? null : Math.round(converted * scope.unit) / scope.unit;
    });
  }

  /** One month: VAT collected and per rate, VAT paid with everything behind it, and the difference. */
  async read(storeId: string, query: z.infer<typeof vatQuerySchema> = {}) {
    const scope = await this.scope(storeId);
    const picked = this.pick(scope, query.month);
    const { range, complete } = monthRanges(picked, scope.today);
    const window = dateWindow(range.from, range.to, scope.timeZone);
    const ids = await this.money.saleIds(storeId, range.from, range.to, scope.timeZone);
    const [collected, orders, items, closing, getsVatBack, companies, adVat, adBills, productCostVat] = await Promise.all([
      this.collected(storeId, scope, picked, ids),
      this.repository.orders(storeId, scope.currency, window.instantFrom, window.instantTo, ids),
      this.bought(storeId, scope, range),
      this.closing(storeId, scope, picked),
      this.repository.getsVatBack(storeId),
      this.repository.feeCompanies(storeId),
      this.repository.adVat(storeId),
      this.money.adBills(storeId, { from: range.from, to: range.to > scope.today ? scope.today : range.to }),
      this.productCosts.unitCostVat(storeId),
    ]);
    const adPlatforms = (Object.keys(AD_COMPANIES) as AdCompany[]).filter((provider) => adVat.has(provider) || adBills.some((bill) => bill.provider === provider));
    const paid = vatPaidTotal(items, scope.unit);
    const of = (...sources: Array<VatPaidItem['source']>) => {
      const own = items.filter((item) => sources.includes(item.source));
      return { knownAmount: vatPaidTotal(own, scope.unit).knownAmount, items: own.sort((a, b) => Number(b.missing !== null) - Number(a.missing !== null) || (b.vat ?? 0) - (a.vat ?? 0) || (b.amount ?? 0) - (a.amount ?? 0)) };
    };
    return {
      month: picked, currency: scope.currency, timezone: scope.timeZone, firstMonth: scope.firstMonth, currentMonth: scope.currentMonth, range, complete,
      /** Null: the merchant has not said. The fees of couriers and payment companies then count in profit as they were reported. */
      getsVatBack,
      /** The ad platforms of this store and the VAT each adds to its bill. Null: not said. */
      adBills: adPlatforms.map((provider) => ({ provider, name: AD_COMPANIES[provider], vatPercent: adVat.get(provider) ?? null })),
      /** What the merchant said about the VAT in unit costs. `vatPercent` null: not said, and product costs count as they were entered. */
      productCostVat,
      /** `byRate` null: too many orders to split. The total does not need the split. */
      collected: { ...collected, byRate: orders && vatByRate(orders, scope.digits) },
      paid: { ...paid, expenses: of('EXPENSE', 'OLD_MONTHLY_COST', 'OLD_ONE_OFF_COST'), purchases: of('PURCHASE'), fees: of('COURIER', 'PAYMENT_COMPANY'), ads: of('AD_PLATFORM'), invoices: of('INVOICE'),
        /** Bills Metrico never sees. Their VAT is only here when the merchant adds it by hand. */
        notIncluded: [...(adPlatforms.length > 0 ? [] : ['AD_PLATFORMS']), ...(companies.courier ? [] : ['COURIER']), ...(companies.gateways > 0 ? [] : ['PAYMENT_COMPANIES']), 'CUSTOMS'],
      },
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
      const [collected, items] = await Promise.all([this.money.saleIds(storeId, range.from, range.to, scope.timeZone).then((ids) => this.collected(storeId, scope, of, ids)), this.bought(storeId, scope, range)]);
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
    await this.productCosts.setGetsVatBack(storeId, input.getsVatBack);
    return input;
  }

  /** The VAT in the unit costs of products. It holds for every cost and every month. */
  async setProductCostVat(storeId: string, input: z.infer<typeof productCostVatSchema>) {
    await this.scope(storeId);
    await this.productCosts.setUnitCostVat(storeId, input);
    return this.productCosts.unitCostVat(storeId);
  }

  /** The VAT an ad platform adds to its bill. It holds for every month, earlier ones too. */
  async setAdVat(storeId: string, input: z.infer<typeof adVatSchema>) {
    await this.scope(storeId);
    await this.repository.setAdVat(storeId, input.provider, input.vatPercent);
    return input;
  }

  /** The VAT on an invoice Metrico has no other record of, in the store currency. */
  async addInvoice(storeId: string, userId: string | null, input: VatInvoiceInput): Promise<{ invoice: Omit<StoredVatInvoice, 'currencyCode'> & { currency: string }; created: boolean }> {
    const scope = await this.scope(storeId);
    if (input.date > scope.today) throw new AppError('The date must not be after today', 400, 'VAT_INVOICE_IN_FUTURE');
    const vatAmount = Math.round(input.vatAmount * scope.unit) / scope.unit;
    if (vatAmount <= 0) throw new AppError('The VAT is too small for this currency', 400, 'VAT_INVOICE_TOO_SMALL');
    const saved = await this.repository.addInvoice(storeId, userId, { clientRequestId: input.clientRequestId ?? null, date: input.date, name: input.name, vatAmount, currencyCode: scope.currency, covers: input.covers === undefined ? vatCompanyIn(input.name) : input.covers });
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
