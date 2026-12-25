import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, startOfReportingWeek, startOfStoreDate, storeDate } from '../../lib/store-dates.js';
import { operatingCostService, type OperatingCostService } from '../costs/index.js';
import { buyingPlanService, convertPurchaseAmount, stockPurchaseService, type BuyingPlanService, type PurchaseConverter, type StockPurchaseService } from '../inventory/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { CashForecastRepository } from './cash-forecast.repository.js';
import { CASH_PACE_DAYS, cashForecast, type CashOrder } from './cash-forecast.js';
import { cashAssumptions, cashMissing, cashWarning, type CashTextsInput } from './cash-forecast-texts.js';
import { cashOrderOf, collectionOf, RATE_FROM_DAYS, RATE_TO_DAYS } from './cash-orders.js';
import type { CashForecastQuery } from './cash-settings.schema.js';
import { cashSettingsService, type CashSettingsService } from './cash-settings.service.js';
import { balanceToday, purchaseCash, suggestedCash } from './cash-stock.js';
import { moneyService, type MoneyService } from './money.service.js';

/** With a courier, an order can be on the way this long before its payout delay starts. */
const LONGEST_TRANSIT_DAYS = 30;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
/** With a courier, parcels on the way are read back to here at least. */
const OWED_DAYS_WITH_COURIER = 60;

/**
 * The cash forecast: reads the stored records once and hands them to the pure week algorithm. Read-only and deterministic: no
 * provider is called and nothing is saved.
 */
export class CashForecastService {
  constructor(
    private readonly repository: Pick<CashForecastRepository, 'firstOrderAt' | 'orders' | 'paidThroughGateway' | 'refunds'> = new CashForecastRepository(),
    private readonly store: Pick<BusinessPerformanceRepository, 'storeSettings' | 'courierConnection'> = new BusinessPerformanceRepository(),
    private readonly settings: Pick<CashSettingsService, 'settings' | 'current'> = cashSettingsService,
    private readonly money: Pick<MoneyService, 'cashInputs'> = moneyService,
    private readonly operating: Pick<OperatingCostService, 'cashCosts'> = operatingCostService,
    private readonly purchases: Pick<StockPurchaseService, 'outstanding' | 'hasAny' | 'paidSince'> = stockPurchaseService,
    private readonly plan: Pick<BuyingPlanService, 'read'> = buyingPlanService,
    private readonly convert: PurchaseConverter = convertPurchaseAmount,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, query: CashForecastQuery) {
    const store = await this.store.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const { currencyCode: currency, ianaTimezone: timeZone } = store;
    const today = storeDate(this.now(), timeZone);
    const [settings, balance, connection] = await Promise.all([this.settings.settings(storeId), this.settings.current(storeId), this.store.courierConnection(storeId)]);
    const connectedSince = connection?.createdAt ?? null;

    // One window covers the pace and every order that can still be paid out. The delivery rate needs a little more history.
    const longestDelay = Math.max(settings.codPayoutDelayDays ?? 0, settings.cardPayoutDelayDays ?? 0);
    const owedDays = connection ? Math.max(OWED_DAYS_WITH_COURIER, longestDelay + LONGEST_TRANSIT_DAYS) : longestDelay;
    const paceFrom = addDateDays(today, -CASH_PACE_DAYS);
    const ordersFrom = addDateDays(today, -Math.max(CASH_PACE_DAYS, owedDays));
    const readFrom = connection ? addDateDays(today, -Math.max(RATE_FROM_DAYS, owedDays)) : ordersFrom;
    const orderWindow = dateWindow(readFrom, today, timeZone);
    const paceWindow = dateWindow(paceFrom, addDateDays(today, -1), timeZone);
    const end = addDateDays(startOfReportingWeek(today), 7 * query.weeks - 1);

    const [firstOrderAt, stored, paidThroughGateway, refunds, inputs, costs, outstanding, hasPurchases, paid, plan] = await Promise.all([
      this.repository.firstOrderAt(storeId),
      this.repository.orders(storeId, currency, orderWindow.instantFrom, orderWindow.instantTo),
      this.repository.paidThroughGateway(storeId, orderWindow.instantFrom),
      this.repository.refunds(storeId, currency, paceWindow.instantFrom, paceWindow.instantTo),
      this.money.cashInputs(storeId, { ordersFrom, adsFrom: paceFrom, to: today }, currency),
      this.operating.cashCosts(storeId, { from: today, to: end, balanceDate: balance?.asOfDate ?? null }),
      this.purchases.outstanding(storeId),
      this.purchases.hasAny(storeId),
      balance === null ? [] : this.purchases.paidSince(storeId, addDateDays(balance.asOfDate, -1), today),
      query.includeSuggested ? this.plan.read(storeId, { listDays: daysBetween(today, end) }) : null,
    ]);

    // Costs without a payment day are spread over their days; expenses are paid whole on theirs. A cost is only in one of the two.
    const { spread: booked, payments: expenses } = costs;

    // --- orders ---
    const context = { currency, timeZone, connectedSince, paidThroughGateway };
    const tooMany = stored.truncated || inputs.truncated;
    /** An order whose payment method is not known only matters while it is in the pace or could still be paid out. */
    const unknownFrom = addDateDays(today, -Math.max(CASH_PACE_DAYS, longestDelay + (connection ? LONGEST_TRANSIT_DAYS : 0)));
    const orders = stored.rows.flatMap((row): CashOrder[] => {
      const costs = inputs.orders.get(row.orderId);
      const order = costs ? cashOrderOf(row, costs, context) : null;
      return order === null || (order.method === null && order.date < unknownFrom) ? [] : [order];
    });
    const rateFrom = startOfStoreDate(addDateDays(today, -RATE_FROM_DAYS), timeZone);
    const rateTo = startOfStoreDate(addDateDays(today, -RATE_TO_DAYS + 1), timeZone);
    const collection = connection ? collectionOf(stored.rows.filter((row) => row.createdAt >= rateFrom && row.createdAt < rateTo), paidThroughGateway) : null;

    // --- per-day reads ---
    const refundsByDay = new Map<string, number | null>();
    for (const refund of refunds.rows) {
      const date = storeDate(refund.at, timeZone);
      const before = refundsByDay.has(date) ? refundsByDay.get(date)! : 0;
      refundsByDay.set(date, before === null || refund.amount === null ? null : before + refund.amount);
    }
    const bookedByDay = new Map(booked.days.map((d) => [d.date, d]));
    const noRateMonths = new Set(booked.unavailable.filter((u) => u.kind === 'FIXED').map((u) => u.when));
    const noRateDays = new Set(booked.unavailable.filter((u) => u.kind === 'ONE_OFF').map((u) => u.when));

    // --- balance and stock ---
    const moved = balance === null || balance.amount === null ? null : await balanceToday({ amount: balance.amount, asOfDate: balance.asOfDate }, paid, today, currency, this.convert);
    const opening = moved === null || moved.amount === null || !expenses ? (moved?.amount ?? null) : expenses.since.amount === null ? null : moved.amount - expenses.since.amount;
    const owed = await purchaseCash(outstanding, today, currency, this.convert);
    const suggested = plan === null ? null : suggestedCash(plan, today);

    const forecast = cashForecast({
      today,
      weeks: query.weeks,
      opening,
      lowCashLevel: settings.lowCashLevel,
      delays: { cod: settings.codPayoutDelayDays, card: settings.cardPayoutDelayDays },
      collection,
      firstOrderDate: firstOrderAt === null ? null : storeDate(firstOrderAt, timeZone),
      orders: tooMany ? null : orders,
      refundsOn: (date) => (refunds.truncated ? null : refundsByDay.has(date) ? refundsByDay.get(date)! : 0),
      adSpendOn: (date) => (inputs.adSpendBlocked ? null : inputs.adSpend.has(date) ? inputs.adSpend.get(date)! : 0),
      // The day of the sync itself was not over yet.
      adSpendThrough: inputs.adsSyncedAt ? addDateDays(storeDate(inputs.adsSyncedAt, timeZone), -1) : inputs.adsSyncedAt,
      adSpendChangePercent: query.adSpendChangePercent,
      fixedCostsOn: (date) => (noRateMonths.has(date.slice(0, 7)) ? null : (bookedByDay.get(date)?.fixed ?? 0)),
      oneOffsOn: (date) => (noRateDays.has(date) ? null : (bookedByDay.get(date)?.oneOff ?? 0)),
      stock: [...owed.payments, ...(suggested?.payments ?? [])],
      expenses: expenses?.due,
    });

    const texts: CashTextsInput = {
      currency,
      today,
      forecast,
      settings,
      balance,
      moved,
      paidOnBalanceDay: balance === null ? 0 : paid.filter((p) => p.paidDate === balance.asOfDate && p.amount > 0).length,
      courier: { connected: connection !== null, rate: collection?.rate ?? null, transitDays: collection?.transitDays ?? null, finished: collection?.finished ?? 0 },
      adSpendChangePercent: query.adSpendChangePercent,
      stock: {
        undated: owed.undated + (suggested?.undated ?? 0),
        withoutPayments: owed.withoutPayments,
        suggestedWithoutTerms: suggested?.suggestedWithoutTerms ?? 0,
        suggestedWithoutCost: suggested?.suggestedWithoutCost ?? 0,
        hasPurchases,
      },
      suggested: plan && suggested ? { orders: suggested.payments.length, truncated: plan.truncated } : null,
      bookedCosts: { notConverted: new Set(booked.unavailable.map((u) => u.id)).size, anyFixed: booked.totals.fixed !== 0 || noRateMonths.size > 0 },
      expenses: expenses && { ...expenses, notConverted: new Set(expenses.due.filter((p) => p.amount === null).map((p) => p.expenseId)).size, anyRepeating: expenses.due.some((p) => p.kind === 'EXPENSE' && !p.once) },
      ordersInOtherCurrency: inputs.otherCurrency,
    };
    return {
      currency,
      today,
      balance: balance === null || balance.amount === null ? null : { amount: balance.amount, asOfDate: balance.asOfDate, ageDays: Math.round((Date.parse(today) - Date.parse(balance.asOfDate)) / 86_400_000) },
      settings,
      courier: { connected: connection !== null, ...(connection ? {} : { note: 'Sales are assumed at order creation.' }) },
      weeks: forecast.weeks,
      lowest: forecast.lowest,
      warning: cashWarning(texts),
      assumptions: cashAssumptions(texts),
      missing: cashMissing(texts),
    };
  }
}
export type CashForecast = Awaited<ReturnType<CashForecastService['read']>>;

export const cashForecastService = new CashForecastService();
