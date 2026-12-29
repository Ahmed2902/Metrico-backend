import type { adsService } from '../ads/index.js';
import type { productLeaderboardService } from '../analytics/index.js';
import type { costsAndExpensesService, moneyService, whoOwesWhatService } from '../business-performance/index.js';
import type { customersService } from '../customers/index.js';
import type { buyingPlanService, valuationService } from '../inventory/index.js';
import { reviewProducts } from './review-section.js';
import { reportMoney } from './section-view.js';
import { figure, table, type Sheet, type SheetCell } from './sheet.js';

/**
 * The sheets, each put together from the answer of the page it belongs to. Pure. Nothing is worked out here but a share or a division
 * of two figures that are already there: the numbers are those of the app.
 */
type Answer<T extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<T>>;
type Money = Answer<typeof moneyService.read>;
type Comparison = NonNullable<Sheet['comparison']>;
export type Campaign = Pick<Answer<typeof adsService.entityList>['items'][number], 'breakEven'> & { entity: { name: string | null; account: { provider: string } }; currency: string | null; current: { spend: number | null } };

const over = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || !b ? null : a / b);
const cents = (value: number | null | undefined) => (value === null || value === undefined ? null : Math.round(value * 100) / 100);
const percent = (value: number | null | undefined) => (value === null || value === undefined ? null : Math.round(value * 1000) / 10);
const orders = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'order' : 'orders'}`;
const named = (product: string | null | undefined, variant: string | null) => `${product ?? 'Unnamed product'}${variant && !['Default', 'Default Title'].includes(variant) ? `, ${variant}` : ''}`;
/** A comparison with a period that is not whole is no comparison. */
const comparable = (sheet: Sheet): Sheet => (sheet.comparison?.complete === false ? { ...sheet, figures: sheet.figures.map((f) => ({ ...f, changePct: null })) } : sheet);

const PLATFORM: Record<string, string> = { META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads' };

export function adsSheet(input: { ads: Answer<typeof adsService.overview>; campaigns: Campaign[]; campaignTotal: number; money: Money; before: Money; comparison: Comparison }): Sheet {
  const { ads, money, before } = input;
  const delivered = money.revenueBasis.applied === 'DELIVERED';
  const of = (read: Money) => {
    const { adSpend, revenue, contributionAfterAds } = read.total;
    return { spend: adSpend.amount, known: adSpend.knownAmount, sales: revenue.netRevenue.amount, left: contributionAfterAds.amount, orders: read.total.orders };
  };
  const now = of(money), then = of(before);
  const { ordersWithEvidence, orders: placed } = ads.firstParty;
  const channels = ads.channels.filter((c) => c.connected || (c.spend.amount ?? c.spend.knownAmount) > 0);
  return comparable({
    sheet: 1, title: 'Ads', currency: ads.currency, asOf: null, comparison: input.comparison,
    figures: [
      figure('spend', 'Ad spend', 'MONEY', now.spend, { previous: then.spend, known: now.known }),
      figure('sales', 'Net sales', 'MONEY', now.sales, { previous: then.sales, goodWhen: 'UP' }),
      figure('salesPerSpend', 'Sales for each 1 spent on ads', 'RATIO', over(now.sales, now.spend), { previous: over(then.sales, then.spend), goodWhen: 'UP' }),
      figure('costPerOrder', delivered ? 'Ad cost per delivered order' : 'Ad cost per order', 'MONEY', over(now.spend, now.orders), { previous: over(then.spend, then.orders), goodWhen: 'DOWN' }),
      figure('leftAfterAds', 'Left after order costs and ads', 'MONEY', now.left, { previous: then.left, goodWhen: 'UP' }),
    ],
    tables: [
      table('channels', 'By channel', 'No ads ran in this period.', [{ label: 'Spend', unit: 'MONEY' }, { label: 'Linked sales', unit: 'MONEY' }, { label: 'Return', unit: 'RATIO' }, { label: 'Orders', unit: 'COUNT' }, { label: 'Platform says', unit: 'MONEY' }],
        channels.map((c) => ({ label: PLATFORM[c.provider] ?? c.provider, detail: null, values: [cents(c.spend.amount), cents(c.shopify.revenue), cents(c.shopify.roas), c.shopify.orders, cents(c.providerReported.purchaseValue)] }))),
      table('campaigns', 'By campaign, most spent first', 'No campaign spent money in this period.', [{ label: 'Spend', unit: 'MONEY' }, { label: 'Return', unit: 'RATIO' }, { label: 'Break-even', unit: 'RATIO' }, { label: 'Result', unit: 'TEXT' }, { label: 'Orders', unit: 'COUNT' }],
        input.campaigns.map(({ entity, currency, current, breakEven }) => {
          const { attributed, breakEven: need, roasVsBreakEven } = breakEven ?? { attributed: null, breakEven: null, roasVsBreakEven: null };
          return {
            label: entity.name ?? 'Unnamed campaign', detail: PLATFORM[entity.account.provider] ?? entity.account.provider,
            // A campaign paid in a currency without a rate has no spend that can stand beside the others.
            values: [currency === ads.currency ? cents(current.spend) : null, cents(attributed?.roas), cents(need?.roas), roasVsBreakEven === null || roasVsBreakEven === undefined ? null : roasVsBreakEven >= 0 ? 'Above' : 'Below', attributed?.orders ?? null] satisfies SheetCell[],
          };
        }), input.campaignTotal),
    ],
    notes: [
      ...(money.revenueBasis.pendingDelivery ? [`Sales are counted when they are delivered.${money.revenueBasis.pendingDelivery.orders ? ` Still on the way and not counted yet: ${orders(money.revenueBasis.pendingDelivery.orders)}.` : ''}`] : []),
      ...(placed > 0 ? [`Linked sales are of orders that Metrico could follow back to an ad. It could follow ${ordersWithEvidence.toLocaleString('en-US')} of ${orders(placed)}, so a channel can have brought more.`] : []),
      'The linked sales of a channel are whole orders, as platforms count them. The return of a campaign counts only product sales, after discounts, refunds and VAT, so it can be held against break-even. That is why it is lower.',
      'Break-even is the return a campaign needs to pay for its products and order costs. Below it, the linked sales did not pay for the ads.',
      'What a platform says are its own counts. Two platforms can claim the same order.',
    ],
  });
}

/** A row of the stock value list, by variant. */
export interface SlowStock { product: { title: string | null }; variant: { title: string | null }; stock: { units: number | null }; value: { amount: number | null }; cover: { unitsPerDay: number | null } }
export function stockSheet(plan: Answer<typeof buyingPlanService.read>, stock: Answer<typeof valuationService.read>, slow: readonly SlowStock[]): Sheet {
  const { totals, slowMoving } = stock;
  const toOrder = plan.suppliers.flatMap((s) => s.items.map((item) => ({ ...item, supplier: s.supplierName }))).filter((item) => item.suggestedUnits > 0).sort((a, b) => (a.orderBy ?? '9').localeCompare(b.orderBy ?? '9') || (a.stockOutDate ?? '9').localeCompare(b.stockOutDate ?? '9') || a.productTitle.localeCompare(b.productTitle));
  const valued = totals.value.state === 'KNOWN';
  return {
    sheet: 1, title: 'Stock and reorder', currency: plan.currency, asOf: plan.today, comparison: null,
    figures: [
      figure('units', 'Units in stock', 'COUNT', totals.units),
      figure('value', 'Stock value, at cost', 'MONEY', valued ? totals.value.amount : null, { known: totals.value.amount ?? 0 }),
      figure('slow', 'Of it in slow stock', 'MONEY', valued ? slowMoving.value : null, { known: slowMoving.value }),
      figure('orderCost', 'Cost of what to order', 'MONEY', plan.totals.suggestedCost, { known: plan.totals.knownCost }),
      figure('due', 'To pay suppliers in the next 30 days', 'MONEY', plan.totals.dueNext30Days),
    ],
    tables: [
      table('order', 'What to order, most urgent first', 'Nothing to order right now.', [{ label: 'Units', unit: 'COUNT' }, { label: 'Order by', unit: 'DATE' }, { label: 'Cost', unit: 'MONEY' }, { label: 'In stock', unit: 'COUNT' }, { label: 'Runs out', unit: 'DATE' }],
        toOrder.map((i) => ({ label: named(i.productTitle, i.variantTitle), detail: i.supplier, values: [i.suggestedUnits, i.orderBy, cents(i.lineCost), i.available, i.stockOutDate] }))),
      table('slow', 'Slow stock, most money first', 'No slow stock.', [{ label: 'Units', unit: 'COUNT' }, { label: 'Value', unit: 'MONEY' }, { label: 'Sold a day', unit: 'COUNT' }],
        slow.map((i) => ({ label: named(i.product.title, i.variant.title), detail: null, values: [i.stock.units, i.value.amount, i.cover.unitsPerDay] })), slowMoving.variants),
    ],
    notes: [
      `Stock is as it was on ${plan.today}, when this report was made.`,
      `Units to order cover the delivery time, your safety days and ${plan.coverDays} days of sales after that.`,
      `Slow stock has more than ${stock.slowMovingDays} days of sales in it, or sold nothing in the last 28 days.`,
      ...(totals.coverage.unitsUnknownCost > 0 ? [`${totals.coverage.unitsUnknownCost.toLocaleString('en-US')} units have no cost, so they are not in the value.`] : []),
    ],
  };
}

export function productSheet(answer: Answer<typeof productLeaderboardService.read>, comparison: Comparison): Sheet {
  const { current, comparison: before } = answer.totals;
  const delivered = answer.revenueBasis === 'DELIVERED';
  const units = (m: { netUnits: number; soldUnits: number }) => (delivered ? m.netUnits : m.soldUnits);
  const { watch } = reviewProducts(answer.items, delivered);
  return comparable({
    sheet: 1, title: 'Product profit', currency: answer.currency, asOf: null, comparison,
    figures: [
      figure('sales', 'Product sales', 'MONEY', current.netProductRevenue, { previous: before.netProductRevenue, goodWhen: 'UP' }),
      figure('cost', 'Cost of the products sold', 'MONEY', current.cogs, { previous: before.cogs }),
      figure('grossProfit', 'Gross profit', 'MONEY', current.contributionBeforeAds, { previous: before.contributionBeforeAds, goodWhen: 'UP' }),
      figure('margin', 'Kept of each sale', 'PERCENT', current.marginPct, {}),
      figure('units', delivered ? 'Units delivered and kept' : 'Units sold', 'COUNT', units(current), { previous: units(before), goodWhen: 'UP' }),
    ],
    tables: [
      table('products', 'By product, most profit first', 'Nothing sold in this period.', [{ label: 'Gross profit', unit: 'MONEY' }, { label: 'Kept', unit: 'PERCENT' }, { label: 'Sales', unit: 'MONEY' }, { label: 'Units', unit: 'COUNT' }, { label: 'Returned', unit: 'PERCENT' }],
        answer.items.map((p) => ({ label: p.product.title ?? 'Unnamed product', detail: null, values: [cents(p.current.contributionBeforeAds), p.current.marginPct ?? null, cents(p.current.netProductRevenue), units(p.current), p.returnRate.value] })), Math.max(answer.items.length, answer.ranking.windowActiveProducts)),
      table('watch', 'Products to look at', 'Nothing flagged.', [], watch.map((w) => ({ label: w.title ?? 'Unnamed product', detail: w.detail, values: [] }))),
    ],
    notes: [
      'Gross profit is sales less the cost of the products. Shipping, fees, ads and salaries are not taken off here: they are in the profit and loss.',
      ...(delivered ? ['Sales are of delivered orders.'] : []),
      ...(current.contributionBeforeAds === null ? ['Gross profit needs a cost for every product that sold. Add the missing ones in Finance, Costs and expenses.'] : []),
    ],
  });
}

/** Fewer could point at a person outside the store. */
const FEW_CUSTOMERS = 5;
export function customerSheet(answer: Answer<typeof customersService.read>, comparison: Comparison): Sheet {
  const { period, summary, identity } = answer;
  // Without customers on the orders, a count of 0 customers would be an invention.
  const known = identity.state !== 'NOT_CAPTURED' || period.orders === 0;
  const pair = (v: { value: number | null; previous: number | null } | null | undefined) => (known && v ? { value: v.value, previous: v.previous } : { value: null, previous: null });
  const line = (key: string, label: string, unit: 'MONEY' | 'COUNT', of: { value: number | null; previous: number | null } | null | undefined, goodWhen: 'UP' | 'DOWN' = 'UP') => {
    const { value, previous } = pair(of);
    return figure(key, label, unit, value, { previous, goodWhen });
  };
  const returning = { value: period.returningCustomers, previous: answer.previous?.returningCustomers ?? null };
  const kind = (label: string, n: number, sales: { amount: number | null }, average: number | null | undefined) => ({ label, detail: null, values: [n, cents(sales.amount), cents(average)] satisfies SheetCell[] });
  return comparable({
    sheet: 1, title: 'Customers', currency: answer.currency, asOf: null, comparison,
    figures: [
      line('customers', 'Customers who bought', 'COUNT', summary.customers),
      line('new', 'New customers', 'COUNT', summary.newCustomers),
      line('returning', 'Returning customers', 'COUNT', returning),
      line('salesPerCustomer', 'Sales per customer', 'MONEY', summary.salesPerCustomer),
      line('costPerNew', 'Ad cost of a new customer', 'MONEY', summary.costPerNewCustomer, 'DOWN'),
      line('profitPerCustomer', 'Net profit per customer', 'MONEY', summary.profitPerCustomer),
    ],
    tables: [
      table('kinds', 'First and repeat orders', 'No orders in this period.', [{ label: 'Orders', unit: 'COUNT' }, { label: 'Sales', unit: 'MONEY' }, { label: 'Average order', unit: 'MONEY' }],
        period.orders === 0 ? [] : [
          kind('First order', period.newOrders, period.netRevenue.new, period.aov.new), kind('Repeat order', period.returningOrders, period.netRevenue.returning, period.aov.returning),
          ...(period.unknownOrders > 0 ? [kind('Not known', period.unknownOrders, period.netRevenue.unknown, null)] : []),
        ]),
      table('firstProduct', 'What brings customers back: by the first product they bought', 'Not enough customers yet.', [{ label: 'Customers', unit: 'COUNT' }, { label: 'Bought again', unit: 'PERCENT' }, { label: 'Sales each', unit: 'MONEY' }],
        !known ? [] : answer.breakdowns.firstProduct.groups.map((g) => ({ label: g.label, detail: null, values: [g.customers, percent(g.repeatRate), cents(g.revenuePerCustomer)], ...(g.customers < FEW_CUSTOMERS ? { lowSample: true as const } : {}) })), known ? answer.breakdowns.firstProduct.groups.length + answer.breakdowns.firstProduct.otherGroups : 0),
    ],
    notes: [
      ...(identity.why ? [`${identity.why.message} ${identity.why.nextStep}`] : []),
      ...(answer.courier.mode === 'COURIER_CONFIRMED' ? ['Only delivered orders count, on the day they were placed.'] : []),
      'The first product looks at the last 12 months, not only at this period.',
    ],
  });
}

const KIND_LABEL: Record<string, string> = {
  STOCK: 'Stock bought', SALARY: 'Salaries', RENT: 'Rent', UTILITIES: 'Utilities', SOFTWARE: 'Software', MARKETING: 'Marketing', OTHER: 'Other expenses', NOT_A_COST: 'Paid, but not a cost', PRODUCT_COST: 'Cost of the products sold',
  ADS: 'Ads', SHIPPING: 'Shipping and courier fees', PAYMENT_FEES: 'Payment fees', RETURNS: 'Lost on returned goods', ORDER_COSTS: 'Other costs of orders', STOCK_LOSS: 'Stock lost or damaged',
};
/** The costs of a month for whoever does the books. Salaries are one line: who earns what does not leave the store in a report. */
export function monthCostsSheet(answer: Answer<typeof costsAndExpensesService.read>): Sheet {
  const { totals, items } = answer;
  const vatOf = (rows: typeof items): SheetCell => {
    const said = rows.flatMap((r) => (r.vat ? [r.vat.amount] : []));
    return said.length === 0 ? '-' : said.includes(null) ? null : cents(said.reduce<number>((sum, v) => sum + v!, 0));
  };
  const bills = items.filter((r) => r.kind !== 'SALARY' && r.month !== null && (r.month.total !== 0 || r.month.notConverted > 0));
  return {
    sheet: 1, title: 'Costs and expenses', currency: answer.currency, asOf: answer.today, comparison: null,
    figures: [
      figure('inProfit', 'Costs in the profit of the month', 'MONEY', totals.inProfit.amount, { known: totals.inProfit.knownAmount }),
      figure('paid', 'Bills paid in the month', 'MONEY', totals.bills.paid),
      figure('open', 'Bills still to pay', 'MONEY', totals.bills.notConverted > 0 ? null : totals.bills.stillToPay, { known: totals.bills.stillToPay }),
    ],
    tables: [
      table('kinds', 'By kind', 'No costs in this month.', [{ label: 'In the profit', unit: 'MONEY' }, { label: 'Bills', unit: 'MONEY' }, { label: 'Still to pay', unit: 'MONEY' }, { label: 'VAT inside', unit: 'MONEY' }],
        [...totals.byKind].sort((a, b) => b.inProfit.knownAmount - a.inProfit.knownAmount).map((k) => {
          const own = items.filter((r) => r.kind === k.kind), billed = own.some((r) => r.month !== null);
          return { label: KIND_LABEL[k.kind] ?? k.kind, detail: null, values: [cents(k.inProfit.amount), billed ? cents(k.bills.total) : '-', !billed ? '-' : k.bills.notConverted > 0 ? null : cents(k.bills.stillToPay), vatOf(own)] };
        })),
      table('bills', 'Every bill, without salaries', 'No bills in this month.', [{ label: 'Amount', unit: 'MONEY' }, { label: 'Still to pay', unit: 'MONEY' }, { label: 'VAT inside', unit: 'MONEY' }],
        bills.map((r) => ({ label: r.name, detail: KIND_LABEL[r.kind] ?? r.kind, values: [cents(r.month!.total), r.month!.notConverted > 0 ? null : cents(r.month!.stillToPay), vatOf([r])] }))),
    ],
    notes: [
      `Costs and bills are as they were entered on ${answer.today}. One that was entered after the month was closed is here, and not in the statement of the closed month.`,
      'Stock is paid for when it is bought and becomes a cost when it sells. That is why bills and costs in the profit differ.',
      'VAT is shown where the bill or the setting says it. "-" means no VAT was entered.',
    ],
  };
}

const PARTY_REASON: Record<string, string> = {
  TOO_MANY_ORDERS: 'Too many orders to add up in one read.', PAYOUT_DAYS_NOT_SET: 'Nobody said yet how often it pays out.', PAID_UP_TO_TOO_OLD: 'The last payout that was marked is too long ago.', ORDER_AMOUNT_UNKNOWN: 'Some orders have no amount.',
};
/** What is known of an amount that is not known in full, so the lines explain the total. */
const knownPart = (of: { amount: number | null; knownAmount: number }, currency: string, why: string | null) => [why, of.amount === null && of.knownAmount > 0 ? `At least ${reportMoney(of.knownAmount, currency)}.` : null].filter(Boolean).join(' ') || null;
export function owedSheet(answer: Answer<typeof whoOwesWhatService.read>): Sheet {
  const { totals, owedToYou, youOwe } = answer;
  return {
    sheet: 1, title: 'Who owes what', currency: answer.currency, asOf: answer.today, comparison: null,
    figures: [
      figure('owedToYou', 'Owed to the store', 'MONEY', totals.owedToYou.amount, { known: totals.owedToYou.knownAmount }),
      figure('youOwe', 'The store owes', 'MONEY', totals.youOwe.amount, { known: totals.youOwe.knownAmount }),
      figure('net', 'Difference', 'MONEY', totals.net),
    ],
    tables: [
      table('toYou', 'Owed to the store', 'Nothing.', [{ label: 'Amount', unit: 'MONEY' }, { label: 'Late', unit: 'MONEY' }, { label: 'Orders', unit: 'COUNT' }], [
        ...owedToYou.payouts.map((p) => ({ label: p.name, detail: knownPart(p, answer.currency, p.reason ? (PARTY_REASON[p.reason] ?? null) : null), values: [cents(p.amount), cents(p.late?.amount), p.reason === 'PAYOUT_DAYS_NOT_SET' ? null : p.orders] })),
        ...(owedToYou.customers.orders > 0 ? [{ label: 'Customers who have not paid', detail: knownPart(owedToYou.customers, answer.currency, null), values: [cents(owedToYou.customers.amount), '-', owedToYou.customers.orders] satisfies SheetCell[] }] : []),
      ]),
      table('youOwe', 'The store owes', 'Nothing.', [{ label: 'Amount', unit: 'MONEY' }, { label: 'Late', unit: 'MONEY' }], [
        ...youOwe.suppliers.map((s) => ({ label: s.name ?? 'Supplier not named', detail: s.amount === null ? knownPart(s, answer.currency, 'Supplier.') : 'Supplier', values: [cents(s.amount), cents(s.lateAmount)] })),
        ...(youOwe.expenses.payments > 0 ? [{ label: 'Bills past their day', detail: null, values: [cents(youOwe.expenses.amount), cents(youOwe.expenses.amount)] }] : []),
      ]),
    ],
    notes: [
      `This is how it stood on ${answer.today}, when this report was made, not at the end of the month.`,
      'Not included, because Metrico cannot see it: tax, open bills of ad platforms, refunds not made yet and what the courier will charge for returns.',
      ...(owedToYou.unclearOrders > 0 ? [`${orders(owedToYou.unclearOrders)} ${owedToYou.unclearOrders === 1 ? 'does' : 'do'} not say how it was paid, so the total is not known in full.`] : []),
    ],
  };
}
