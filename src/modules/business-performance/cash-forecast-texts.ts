/** The plain sentences of the cash forecast: the warning, what it is built from and what the merchant can fill in. Pure. */
import type { cashForecast } from './cash-forecast.js';
import { MIN_FINISHED_COD_ORDERS } from './cash-orders.js';

type Forecast = ReturnType<typeof cashForecast>;
export interface MissingItem {
  key: string;
  text: string;
  /** The page to fill it in, when it is not the cash forecast page itself. */
  fixPath: string | null;
}

export interface CashTextsInput {
  currency: string;
  today: string;
  forecast: Forecast;
  settings: { codPayoutDelayDays: number | null; cardPayoutDelayDays: number | null; lowCashLevel: number | null };
  /** `amount` null: saved in `currency` and not convertible. */
  balance: { amount: number | null; asOfDate: string; currency: string } | null;
  /** Supplier payments made since the balance. `paidSince` null: one could not be converted. */
  moved: { paidSince: number | null; payments: number } | null;
  /** Supplier payments marked paid on the day of the balance itself. */
  paidOnBalanceDay: number;
  courier: { connected: boolean; rate: number | null; transitDays: number | null; finished: number };
  adSpendChangePercent: number;
  stock: { undated: number; withoutPayments: number; suggestedWithoutTerms: number; suggestedWithoutCost: number; hasPurchases: boolean };
  /** Set when the buying plan's suggestions were asked for. */
  suggested: { orders: number; truncated: { shown: number; total: number } | null } | null;
  bookedCosts: { notConverted: number; anyFixed: boolean };
  /** Payments of expenses (AHM-324). Null or left out: switched off. `since`: made after the day of the balance. */
  expenses?: { since: { amount: number | null; payments: number }; paidOnBalanceDay: number; takenAsPaid: boolean; notConverted: number; anyRepeating: boolean } | null;
  ordersInOtherCurrency: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const cashDayText = (date: string) => `${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
/** The form the app shows: "EGP 1,512.80". */
export const cashAmountText = (value: number, currency: string) => `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n.toLocaleString('en-US')} ${many}`);
const days = (n: number) => count(n, 'day', 'days');

const COSTS_PAGE = '/app/settings?tab=costs';
const SHIPPING_PAGE = '/app/settings?tab=shipping';
const CONNECTIONS_PAGE = '/app/integrations';
const SHOPIFY_CONNECTION = '/app/integrations#shopify-integration';

export function cashMissing(input: CashTextsInput): MissingItem[] {
  const { forecast, settings, balance, courier, stock, currency } = input;
  const { gaps, beyond, notConverted } = forecast;
  const out: MissingItem[] = [];
  const add = (key: string, text: string, fixPath: string | null = null) => out.push({ key, text, fixPath });

  if (balance === null) add('balance', 'Enter how much cash you have today. Without it the forecast shows money in and out, but no balance.');
  else if (balance.amount === null) add('balance_currency', `Your last balance was saved in ${balance.currency} and there is no exchange rate to ${currency} for it. Enter it again.`);
  if (gaps.codDelay) add('cod_payout_delay', `Enter how many days after ${courier.connected ? 'delivery' : 'the order'} your cash on delivery is paid out to you.`);
  if (gaps.cardDelay) add('card_payout_delay', 'Enter how many days after the order your card payments are paid out to you.');
  if (gaps.tooManyOrders) add('too_many_orders', 'There are more orders than one forecast can read, so the money from sales is not shown rather than shown in part.');
  if (gaps.salesHistory) add('sales_history', 'At least 3 full days since your first order are needed to know your daily pace.');
  if (gaps.ordersWithoutMethod > 0)
    add('payment_method', `Shopify does not say how ${count(gaps.ordersWithoutMethod, 'recent order was', 'recent orders were')} paid, or ${gaps.ordersWithoutMethod === 1 ? 'it was' : 'they were'} paid partly in cash on delivery. Until that is known, cash on delivery and card money cannot be told apart. Orders imported a while ago were saved without it: open Connections and press Sync all Shopify data on the Shopify card.`, SHOPIFY_CONNECTION);
  if (gaps.deliveryRate)
    add('delivery_rate', courier.rate === null ? `Your delivery rate needs at least ${MIN_FINISHED_COD_ORDERS} finished cash on delivery orders. There ${courier.finished === 1 ? 'is' : 'are'} ${courier.finished} so far.` : 'The courier gave no delivery dates, so the days from order to delivery are not known.');
  if (gaps.ordersWithoutTotal > 0) add('order_total', `The amount received is not known for ${count(gaps.ordersWithoutTotal, 'order', 'orders')}: Shopify gave no total, or only part was paid.`);
  const { COURIER_SHIPPING: noCourierFee, COURIER_RETURN: noReturnFee, SHIPPING: noShipping, OTHER: noOtherCost } = gaps.ordersWithoutCosts;
  if (noCourierFee > 0) add('courier_shipping_fee', `There is no usable shipping fee from the courier in ${currency} for ${count(noCourierFee, 'order', 'orders')}: the courier gave none, or no parcel is linked yet. You can use your own shipping cost instead of the courier’s, with a start date before ${noCourierFee === 1 ? 'this order' : 'these orders'}. It then counts in your profit numbers too.`, SHIPPING_PAGE);
  if (noShipping > 0) add('shipping_cost', `The shipping cost of ${count(noShipping, 'order', 'orders')} is not known. Set your shipping cost, with a start date before ${noShipping === 1 ? 'this order' : 'these orders'}.`, SHIPPING_PAGE);
  if (noReturnFee > 0) add('courier_return_fee', `There is no usable return shipping fee from the courier in ${currency} for ${count(noReturnFee, 'order that has a return parcel', 'orders that have a return parcel')}. It is not guessed, so shipping and fees are not known until the courier gives it.`);
  if (noOtherCost > 0) add('shipping_and_fees', `The payment fee or another cost of ${count(noOtherCost, 'order', 'orders')} is not known. Add a fee rule for each payment method.`, COSTS_PAGE);
  if (gaps.adSpend) add('ad_spend', 'Ad spend could not be read in full for the last 28 days: an ad channel has to be chosen, an ad account is in another currency without an exchange rate, or your ad accounts were not synced in the last days.', CONNECTIONS_PAGE);
  if (gaps.refunds) add('refunds', 'The refunds of the last 28 days are not known in full, so refunds are not projected.');
  const costsNotConverted = input.bookedCosts.notConverted + (input.expenses?.notConverted ?? 0);
  if (costsNotConverted > 0) add('cost_currency', `${count(costsNotConverted, 'fixed or one-off cost is', 'fixed or one-off costs are')} in a currency without an exchange rate to ${currency}.`, COSTS_PAGE);
  else if (!input.bookedCosts.anyFixed && !input.expenses?.anyRepeating) add('fixed_costs', 'No fixed costs are entered for these weeks, such as rent and salaries. Add them if you pay any.', COSTS_PAGE);
  if (!stock.hasPurchases) add('purchases', 'No stock purchases are recorded, so no payment to a supplier is in the forecast. Add what you have ordered or plan to buy.');
  if (stock.undated > 0) add('payment_date', `${count(stock.undated, 'supplier payment has', 'supplier payments have')} no due date yet, so ${stock.undated === 1 ? 'it is' : 'they are'} not in any week. Enter the expected arrival date or a due date, or mark ${stock.undated === 1 ? 'it' : 'them'} paid.`);
  if (stock.withoutPayments > 0) add('purchase_total', `${count(stock.withoutPayments, 'purchase has', 'purchases have')} no known payments, because a cost or the supplier’s terms were not known. Enter what you will pay and when, or that there is nothing to pay.`);
  if (beyond.count > 0) add('payments_after_horizon', `${count(beyond.count, 'supplier payment', 'supplier payments')}${beyond.amount === null ? '' : `, ${cashAmountText(beyond.amount, currency)},`} ${beyond.count === 1 ? 'is' : 'are'} due after ${cashDayText(forecast.end)}, the last day shown.`);
  if (notConverted.length > 0) add('payment_currency', `${count(notConverted.length, 'supplier payment is', 'supplier payments are')} in a currency without an exchange rate to ${currency}, so ${notConverted.length === 1 ? 'its week is' : 'their weeks are'} unknown.`);
  if (input.moved && input.moved.paidSince === null) add('payment_currency_paid', `A supplier payment made since your balance has no exchange rate to ${currency}. Enter today’s balance to leave it out.`);
  if (balance !== null && input.expenses && input.expenses.since.amount === null) add('expense_currency_paid', `A payment of an expense made since your balance has no exchange rate to ${currency}. Enter today’s balance to leave it out.`);
  if (stock.suggestedWithoutTerms > 0) add('supplier_terms', `${count(stock.suggestedWithoutTerms, 'suggested order has', 'suggested orders have')} no supplier or no payment terms, so ${stock.suggestedWithoutTerms === 1 ? 'it is' : 'they are'} not in the forecast. Set the supplier and how you pay them.`);
  if (stock.suggestedWithoutCost > 0) add('suggested_cost', `${count(stock.suggestedWithoutCost, 'suggested order has', 'suggested orders have')} a product without a cost, so ${stock.suggestedWithoutCost === 1 ? 'it is' : 'they are'} not in the forecast. Add the missing product costs.`, COSTS_PAGE);
  if (input.suggested?.truncated) add('suggested_shortened', `Suggested orders cover your ${input.suggested.truncated.shown.toLocaleString('en-US')} best-selling variants out of ${input.suggested.truncated.total.toLocaleString('en-US')}.`);
  if (settings.lowCashLevel === null) add('low_cash_level', 'Enter the lowest balance you are comfortable with, to be warned before you reach it.');
  return out;
}

export function cashAssumptions(input: CashTextsInput): Array<{ key: string; text: string }> {
  const { forecast, settings, balance, moved, courier, currency } = input;
  const out: Array<{ key: string; text: string }> = [];
  const add = (key: string, text: string) => out.push({ key, text });
  if (balance !== null && balance.amount !== null) {
    const since = input.expenses?.since;
    const paidSince = [
      ...(moved && moved.payments > 0 && moved.paidSince !== null ? [`${cashAmountText(moved.paidSince, currency)} paid to suppliers`] : []),
      ...(since && since.payments > 0 && since.amount !== null ? [`${cashAmountText(since.amount, currency)} paid for expenses`] : []),
    ];
    const entered = `The forecast starts from the ${cashAmountText(balance.amount, currency)} you entered for ${cashDayText(balance.asOfDate)}`;
    if (balance.asOfDate === input.today) add('balance_date', `${entered}.`);
    else if (paidSince.length > 0) add('balance_date', `${entered}, less ${paidSince.join(' and ')} since. Other money that moved since then is not known, so it is not counted.`);
    else add('balance_date', `${entered}. Money that moved since then is not known, so it is not counted. Enter today’s balance for a better forecast.`);
  }
  if (input.paidOnBalanceDay > 0) add('paid_on_balance_day', `${count(input.paidOnBalanceDay, 'supplier payment was', 'supplier payments were')} marked paid on ${cashDayText(balance!.asOfDate)}, the day of your balance. ${input.paidOnBalanceDay === 1 ? 'It is' : 'They are'} taken to be in that balance already. If not, enter your balance again.`);
  const onBalanceDay = input.expenses?.paidOnBalanceDay ?? 0;
  if (onBalanceDay > 0) add('expenses_paid_on_balance_day', `${count(onBalanceDay, 'payment of an expense was', 'payments of expenses were')} made on ${cashDayText(balance!.asOfDate)}, the day of your balance. ${onBalanceDay === 1 ? 'It is' : 'They are'} taken to be in that balance already. If not, enter your balance again.`);
  if (forecast.paceKnown) add('pace', `From tomorrow on, sales, ad spend, shipping, fees and refunds continue at the daily pace of the last ${forecast.paceDays === 1 ? 'full day' : `${forecast.paceDays} full days`}. No growth is added.`);
  const delays = [
    ...(forecast.used.cod && settings.codPayoutDelayDays !== null ? [`cash on delivery ${days(settings.codPayoutDelayDays)} after ${courier.connected ? 'delivery' : 'the order'}`] : []),
    ...(forecast.used.card && settings.cardPayoutDelayDays !== null ? [`card payments ${days(settings.cardPayoutDelayDays)} after the order`] : []),
  ];
  if (delays.length > 0) add('payout_delays', `Payout dates are based on your own setting: ${delays.join(' and ')}. No connected source gives the real payout dates.`);
  if (!courier.connected) add('sales_assumed', 'No courier is connected, so every sale is assumed to be delivered and paid.');
  else if (forecast.used.cod && courier.rate !== null && courier.transitDays !== null)
    add('delivery_rate', `${Math.round(courier.rate * 1000) / 10}% of cash on delivery orders are expected to be delivered and paid, ${days(courier.transitDays)} after the order on average. This is your own rate over ${courier.finished.toLocaleString('en-US')} finished orders, also used for parcels still on the way.`);
  add('shipping_and_fees', 'Shipping and fees are shipping, return shipping, payment fees and your other costs per order. They leave on the day the order’s money is paid out. Product cost is not in them: stock is counted when you pay for it.');
  if (input.bookedCosts.anyFixed) add('fixed_costs', 'Monthly fixed costs are spread over the days of their month, because no payment day is stored. One-off costs count on their date.');
  if (input.expenses?.takenAsPaid) add('expenses_taken_as_paid', 'Expenses whose payments you do not mark as paid are taken as paid on their payment day.');
  add('tax', 'Tax that customers pay is in the money coming in. Paying it on to the tax authority is not in the forecast.');
  if (input.suggested && input.suggested.orders > 0) add('suggested_orders', 'Suggested stock orders are included on the day each one has to be placed, together per supplier, and paid on that supplier’s terms. Each product is ordered once: a later order for the same product is not included.');
  if (input.ordersInOtherCurrency > 0) add('other_currency', `${count(input.ordersInOtherCurrency, 'recent order', 'recent orders')} in another currency ${input.ordersInOtherCurrency === 1 ? 'is' : 'are'} left out.`);
  if (input.adSpendChangePercent !== 0) add('ad_spend_change', `Ad spend is ${input.adSpendChangePercent > 0 ? 'raised' : 'cut'} by ${Math.abs(input.adSpendChangePercent)}%. Sales are kept as they are, although a change in ads usually changes them.`);
  return out;
}

/** Something to pay inside the weeks may be missing: a purchase, a payment or a suggested order with no known amount or date. */
const mayBeMissing = ({ stock, suggested }: CashTextsInput) => Boolean(suggested?.truncated) || stock.withoutPayments > 0 || stock.undated > 0 || stock.suggestedWithoutTerms > 0 || stock.suggestedWithoutCost > 0;

/** Payments the balance does not include, in words. Null when there are none. A reassuring sentence must not hide them. */
function notIncluded(input: CashTextsInput): string | null {
  const { undated, withoutPayments, suggestedWithoutTerms, suggestedWithoutCost } = input.stock;
  const { beyond } = input.forecast;
  const parts = [
    ...(undated > 0 ? [count(undated, 'supplier payment without a date', 'supplier payments without a date')] : []),
    ...(withoutPayments > 0 ? [count(withoutPayments, 'purchase without known payments', 'purchases without known payments')] : []),
    ...(beyond.count > 0 ? [`${count(beyond.count, 'supplier payment', 'supplier payments')} due after ${cashDayText(input.forecast.end)}`] : []),
    ...(suggestedWithoutTerms > 0 || suggestedWithoutCost > 0 ? ['suggested orders without payment terms or a cost'] : []),
    ...(input.suggested?.truncated ? [`suggested orders for ${(input.suggested.truncated.total - input.suggested.truncated.shown).toLocaleString('en-US')} other variants`] : []),
  ];
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The first week whose closing balance is not known. Every week after it is not known either. */
export const unknownFrom = (weeks: Forecast['weeks']): string | null => weeks.find((w) => w.closing === null)?.from ?? null;

/**
 * The verdict on the weeks, in words. "OK" is only said when nothing to pay inside the weeks may be missing: otherwise the state is
 * UNKNOWN, and the message still says what the known amounts give. A shortage that is known stays a shortage.
 */
export function cashWarning(input: CashTextsInput): { state: Forecast['verdict']['state']; week: string | null; shortBy: number | null; message: string } {
  const { currency, forecast, settings } = input;
  const { verdict, lowest, weeks } = forecast;
  const level = settings.lowCashLevel;
  const week = (date: string) => `the week of ${cashDayText(date)}`;
  const answer = (message: string) => ({ ...verdict, message });
  if (verdict.state === 'UNKNOWN' || lowest === null) {
    if (weeks[0]!.opening === null) return answer(input.balance === null ? 'Enter how much cash you have to see whether it runs low.' : 'Your balance could not be read in your store currency, so it is not known whether cash runs low.');
    return answer('Some amounts are not known, so the balance cannot be worked out for every week. See what is missing.');
  }
  const leftOut = notIncluded(input);
  const without = leftOut === null ? '' : ` This does not include ${leftOut}.`;
  if (verdict.state === 'OK') {
    const stays = `cash stays ${level === null ? 'at or above zero' : `at or above your level of ${cashAmountText(level, currency)}`} for ${weeks.length} weeks`;
    const low = `is ${cashAmountText(lowest.closing, currency)}, in ${week(lowest.week)}.`;
    if (mayBeMissing(input)) return { state: 'UNKNOWN', week: null, shortBy: null, message: `On what is known, ${stays}, but this does not include ${leftOut}. The lowest known balance ${low}` };
    return answer(`${stays[0]!.toUpperCase()}${stays.slice(1)}. The lowest ${low}${without}`);
  }
  const below = verdict.state === 'BELOW_ZERO' ? 'below zero' : `below your level of ${cashAmountText(level!, currency)}`;
  const short = cashAmountText(verdict.shortBy!, currency);
  const unknown = unknownFrom(weeks);
  const when =
    verdict.week === lowest.week ? `You are ${short} short that week${unknown === null ? ', the lowest one' : ''}.` : `At the lowest${unknown === null ? '' : ' known'}, in ${week(lowest.week)}, you are ${short} short.`;
  const rest = unknown === null ? '' : ` Weeks from ${cashDayText(unknown)} on are not known, so more can be missing. See what is missing.`;
  return answer(`Cash goes ${below} in ${week(verdict.week!)}. ${when}${rest}${without}`);
}
