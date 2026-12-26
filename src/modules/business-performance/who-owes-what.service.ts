import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { dateWindow, storeDate } from '../../lib/store-dates.js';
import { courierLabel, expenseService, minorDigits, paymentFeeService, resolveCourierCodFee, resolveCourierShippingFee, type ExpenseService, type PaymentFeeService } from '../costs/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { convertPurchaseAmount, lacksPaymentPlan, stockPurchaseService, type PurchaseConverter, type StockPurchaseService } from '../inventory/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { CashForecastRepository } from './cash-forecast.repository.js';
import { cashSettingsService, type CashSettingsService } from './cash-settings.service.js';
import { COD_PARTY, isDirectPayment, ONLINE_PARTY, payoutParties, readFrom, sumOf, supplierDebts, unpaidByCustomers, UNPAID_STATUSES, WHO_OWES_WHAT_FLAG, type OwedOrder, type OwedOrderRow, type PayoutParty, type SupplierBill } from './who-owes-what.js';
import { WhoOwesWhatRepository } from './who-owes-what.repository.js';

export const CUSTOMERS_PARTY = 'customers';
/** Late payments of expenses in one answer. A store with more gets no total. */
const EXPENSE_LIMIT = 500;

const day = z
  .string()
  .regex(/^20\d{2}-\d{2}-\d{2}$/, 'Use a date such as 2026-03-15')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date');
const partyKey = z.string().min(1).max(200).regex(/^[\p{L}\p{N}_]+$/u);

export const owedOrdersQuerySchema = z.object({ party: partyKey, page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) });
export const paidUpToSchema = z.object({ party: partyKey, paidUpTo: day.nullable() }).strict();

interface Fees {
  amount: number | null;
  knownAmount: number;
  unknownOrders: number;
}

/** Who owes the business money and what the business owes, today (AHM-330, docs/WHO_OWES_WHAT.md). No provider is called. */
export class WhoOwesWhatService {
  constructor(
    private readonly orders: Pick<CashForecastRepository, 'orders' | 'notPaid' | 'paidThroughGateway'> = new CashForecastRepository(),
    private readonly marks: Pick<WhoOwesWhatRepository, 'paidUpTo' | 'hasGateway' | 'save'> = new WhoOwesWhatRepository(),
    private readonly store: Pick<BusinessPerformanceRepository, 'storeSettings' | 'courierConnection'> = new BusinessPerformanceRepository(),
    private readonly settings: Pick<CashSettingsService, 'settings'> = cashSettingsService,
    private readonly fees: Pick<PaymentFeeService, 'rangeRows'> = paymentFeeService,
    private readonly purchases: Pick<StockPurchaseService, 'outstanding'> = stockPurchaseService,
    private readonly expenses: Pick<ExpenseService, 'enabled' | 'payments'> = expenseService,
    private readonly flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService,
    private readonly convert: PurchaseConverter = convertPurchaseAmount,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async context(storeId: string) {
    if (!(await this.flags.isEnabledOrThrow(storeId, WHO_OWES_WHAT_FLAG))) throw new AppError('This page is not switched on for this store', 404, 'WHO_OWES_WHAT_NOT_ENABLED');
    const store = await this.store.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const { currencyCode: currency, ianaTimezone: timeZone } = store;
    return { currency, timeZone, today: storeDate(this.now(), timeZone), unit: 10 ** minorDigits(currency) };
  }

  private async owedToYou(storeId: string, context: Awaited<ReturnType<WhoOwesWhatService['context']>>) {
    const { currency, timeZone, today, unit } = context;
    const [settings, connection, paidUpTo] = await Promise.all([this.settings.settings(storeId), this.store.courierConnection(storeId), this.marks.paidUpTo(storeId)]);
    const delays = { cod: settings.codPayoutDelayDays, card: settings.cardPayoutDelayDays };
    const window = dateWindow(readFrom(today, { delays, paidUpTo, courier: connection !== null }), today, timeZone);
    const [stored, unpaid] = await Promise.all([this.orders.orders(storeId, currency, window.instantFrom, window.instantTo), this.orders.notPaid(storeId, currency, UNPAID_STATUSES)]);
    const oldest = unpaid.rows.reduce((first, row) => (row.createdAt < first ? row.createdAt : first), window.instantFrom);
    const paidThroughGateway = await this.orders.paidThroughGateway(storeId, oldest);
    const courier = connection && { name: courierLabel('BOSTA'), connectedSince: connection.createdAt };
    const { parties, unclear } = payoutParties(stored.rows, { today, currency, timeZone, unit, courier, paidThroughGateway, delays, paidUpTo, truncated: stored.truncated });
    const customers = unpaidByCustomers(unpaid.rows, { currency, timeZone, paidThroughGateway });
    return { connected: connection !== null, rows: stored.rows, parties, unclear, customers, tooManyUnpaid: unpaid.truncated };
  }

  /** What the courier or the payment company keeps for the orders it still has to pay out. */
  private async feesOf(storeId: string, currency: string, unit: number, rows: readonly OwedOrderRow[], parties: readonly PayoutParty[]): Promise<Map<string, Fees>> {
    const owed = (party: PayoutParty) => party.rows.filter((row) => row.state !== 'NOT_COLLECTED_YET');
    const byOrder = new Map(rows.map((row) => [row.orderId, row]));
    const cardDays = parties.filter((p) => p.kind === 'PAYMENT_COMPANY').flatMap((p) => owed(p).map((row) => row.orderDate)).sort();
    const card = cardDays.length === 0 ? null : await this.fees.rangeRows(storeId, cardDays[0]!, cardDays.at(-1)!);
    const cardFees = new Map(card?.rows.map((row) => [row.orderId, row.total]));
    const feeOf = (party: PayoutParty, orderId: string) => {
      if (party.kind === 'PAYMENT_COMPANY') return cardFees.get(orderId) ?? null;
      const { shipments } = byOrder.get(orderId)!;
      const shipping = resolveCourierShippingFee(currency, shipments).amount;
      const cod = resolveCourierCodFee(currency, shipments).amount;
      return shipping === null || cod === null ? null : shipping + cod;
    };
    return new Map(
      parties.map((party) => {
        const { amount, knownAmount, unknownOrders } = sumOf(owed(party).map((row) => ({ amount: feeOf(party, row.orderId) })), unit);
        return [party.key, { amount: party.amount === null ? null : amount, knownAmount, unknownOrders }];
      }),
    );
  }

  private async youOwe(storeId: string, { currency, today, unit }: { currency: string; today: string; unit: number }) {
    const [purchases, expensesOn] = await Promise.all([this.purchases.outstanding(storeId), this.expenses.enabled(storeId)]);
    const placed = purchases.filter((purchase) => purchase.status === 'ORDERED' || purchase.status === 'RECEIVED');
    const bills: Array<{ name: string | null; bill: SupplierBill | null }> = [];
    for (const purchase of placed) {
      if (lacksPaymentPlan(purchase)) bills.push({ name: purchase.supplierName, bill: null });
      for (const payment of purchase.payments) {
        if (payment.paidDate !== null || payment.amount <= 0) continue;
        const { dueDate, label } = payment;
        const amount = purchase.currencyCode === currency ? payment.amount : await this.convert(payment.amount, purchase.currencyCode, currency, dueDate === null || dueDate > today ? today : dueDate);
        bills.push({ name: purchase.supplierName, bill: { purchaseId: purchase.id, label, dueDate, amount: amount === null ? null : Math.round(amount * unit) / unit, late: dueDate !== null && dueDate < today } });
      }
    }
    const suppliers = supplierDebts(bills, unit);
    const late = expensesOn ? await this.expenses.payments(storeId, { status: 'LATE', page: 1, limit: EXPENSE_LIMIT }) : null;
    const lateBills = (late?.items ?? []).map((p) => ({ expenseId: p.expenseId, periodStart: p.periodStart, name: p.name, date: p.date, amount: p.planned.storeAmount }));
    const lateSum = sumOf(lateBills, unit);
    const all = late !== null && late.pagination.total > lateBills.length;
    return {
      suppliers,
      expenses: { amount: all ? null : lateSum.amount, knownAmount: lateSum.knownAmount, payments: late?.pagination.total ?? 0, items: lateBills },
      plannedPurchases: purchases.filter((purchase) => purchase.status === 'PLANNED').length,
    };
  }

  async read(storeId: string) {
    const context = await this.context(storeId);
    const { currency, today, unit } = context;
    const [owed, owe] = await Promise.all([this.owedToYou(storeId, context), this.youOwe(storeId, context)]);
    const fees = await this.feesOf(storeId, currency, unit, owed.rows, owed.parties);
    const minus = (a: number, b: number) => (Math.round(a * unit) - Math.round(b * unit)) / unit;
    const parties = owed.parties.map(({ rows: _rows, ...party }) => {
      const fee = fees.get(party.key)!;
      return { ...party, fees: party.assumed ? null : fee, amountAfterFees: party.assumed || party.amount === null || fee.amount === null ? null : minus(party.amount, fee.amount) };
    });
    const customers = sumOf(owed.customers, unit);
    const customersAmount = owed.tooManyUnpaid ? null : customers.amount;
    const total = (parts: ReadonlyArray<{ amount: number | null; knownAmount: number }>, unknown = false) => {
      const { knownAmount } = sumOf(parts.map((part) => ({ amount: part.knownAmount })), unit);
      return { amount: unknown || parts.some((part) => part.amount === null) ? null : knownAmount, knownAmount };
    };
    const toYou = total([...parties, { amount: customersAmount, knownAmount: customers.knownAmount }], owed.unclear > 0);
    const byYou = total([...owe.suppliers, owe.expenses]);
    return {
      currency,
      today,
      courier: { connected: owed.connected },
      totals: { owedToYou: toYou, youOwe: byYou, net: toYou.amount === null || byYou.amount === null ? null : minus(toYou.amount, byYou.amount) },
      owedToYou: {
        payouts: parties,
        customers: { ...customers, amount: customersAmount, tooMany: owed.tooManyUnpaid },
        /** Recent orders that do not say how, or through whom, they were paid. */
        unclearOrders: owed.unclear,
      },
      youOwe: owe,
      /** What nobody can read from here, so it is never in a total. */
      notIncluded: ['TAX', 'AD_PLATFORM_BILLS', 'REFUNDS_NOT_MADE_YET', 'COURIER_FEES_FOR_RETURNS'] as const,
    };
  }

  /** The orders behind one courier, one payment company, or `customers`. Late ones first, then the oldest. */
  async ordersOf(storeId: string, query: z.infer<typeof owedOrdersQuerySchema>) {
    const context = await this.context(storeId);
    const owed = await this.owedToYou(storeId, context);
    const party = owed.parties.find((p) => p.key === query.party);
    if (!party && query.party !== CUSTOMERS_PARTY) throw new AppError('Nobody with this name owes you money', 404, 'OWED_PARTY_NOT_FOUND');
    const rank = (row: OwedOrder) => (row.state === 'LATE' ? 0 : row.state === 'NOT_COLLECTED_YET' ? 2 : 1);
    const rows = [...(party?.rows ?? owed.customers)].sort((a, b) => rank(a) - rank(b) || (a.date ?? a.orderDate).localeCompare(b.date ?? b.orderDate) || a.orderId.localeCompare(b.orderId));
    const skip = (query.page - 1) * query.limit;
    return {
      currency: context.currency,
      party: { key: query.party, name: party?.name ?? 'Customers' },
      items: rows.slice(skip, skip + query.limit),
      pagination: { page: query.page, limit: query.limit, total: rows.length, pages: Math.ceil(rows.length / query.limit) },
    };
  }

  /** The merchant says a courier or payment company has paid out everything up to a day. */
  async markPaidUpTo(storeId: string, userId: string | null, { party, paidUpTo }: z.infer<typeof paidUpToSchema>) {
    const { today } = await this.context(storeId);
    if (paidUpTo !== null && paidUpTo > today) throw new AppError(`This day cannot be after today (${today})`, 400, 'PAID_UP_TO_IN_FUTURE');
    const known = party === COD_PARTY || party === ONLINE_PARTY || (!isDirectPayment(party) && (await this.marks.hasGateway(storeId, party)));
    if (!known) throw new AppError('No order was paid through this company', 404, 'OWED_PARTY_NOT_FOUND');
    await this.marks.save(storeId, userId, party, paidUpTo);
    return this.read(storeId);
  }
}

export const whoOwesWhatService = new WhoOwesWhatService();
