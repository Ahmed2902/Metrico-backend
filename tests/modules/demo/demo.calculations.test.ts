import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import '../../../src/demo-dataset-steps.js';
import { demoContext } from '../../../src/lib/data-mode.js';
import { prisma } from '../../../src/lib/prisma.js';
import { addDateDays } from '../../../src/lib/store-dates.js';
import { adsService } from '../../../src/modules/ads/index.js';
import { STRIDE_PLAN_CATALOG } from '../../../src/modules/billing/billing.catalog.js';
import { billingService } from '../../../src/modules/billing/billing.service.js';
import { profitAndLossService, vatService, whoOwesWhatService } from '../../../src/modules/business-performance/index.js';
import { moneyService } from '../../../src/modules/business-performance/money.service.js';
import { createDemoDataset } from '../../../src/modules/demo/demo.service.js';
import { demoId } from '../../../src/modules/demo/demo.fixture.js';
import { exportService } from '../../../src/modules/exports/index.js';
import { orderDetailService } from '../../../src/modules/orders/index.js';
import { buildReportEmail } from '../../../src/modules/report-schedules/schedule-email.js';
import { periodFor } from '../../../src/modules/report-schedules/index.js';
import { reportService } from '../../../src/modules/reports/index.js';
import { courierOutcomesService, rightNowService } from '../../../src/modules/shipments/index.js';

/**
 * The money worked out a second time, from the stored rows alone, for both demo stores. The arithmetic here is written from the documents
 * (MONEY, COURIER_PROFIT, EXPENSES) and uses no calculation of the app, so a rule that changes by accident shows as a difference.
 */
const TIME_ZONE = 'Africa/Cairo';
const storeId = demoId('calc-store');
const catalog = {
  store: { id: storeId, name: 'Calculations', shopifyShopId: '9', myshopifyDomain: 'calc.myshopify.com', currencyCode: 'USD', ianaTimezone: TIME_ZONE },
  products: Array.from({ length: 5 }, (_, i) => ({
    id: demoId(`calc-product:${i}`), shopifyProductId: `gid://shopify/Product/${900 + i}`, title: `Product ${i + 1}`, handle: `product-${i}`,
    variants: [{ id: demoId(`calc-variant:${i}`), shopifyVariantId: `gid://shopify/ProductVariant/${950 + i}`, title: 'Default', price: 49 + i * 10, sku: `C-${i}` }],
  })),
};

const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const day = (at: Date) => localDay.format(at);
const n = (value: unknown) => (value === null || value === undefined ? 0 : Number(String(value)));
/** The last whole month: the running one has too few orders in its first days. */
const lastMonth = () => addDateDays(`${day(new Date()).slice(0, 7)}-01`, -1).slice(0, 7);
const add = <T>(rows: readonly T[], pick: (row: T) => number) => rows.reduce((sum, row) => sum + pick(row), 0);

/** Every order with its own money and the day it counts, from the rows alone. */
async function byHand() {
  const { getsVatBack, unitCostVatPercent, unitCostVatOnTop } = await prisma.store.findUniqueOrThrow({ where: { id: storeId } });
  // The courier store typed costs with their VAT inside and gets it back; the other typed them before VAT and does not.
  const costRate = 1 + n(unitCostVatPercent) / 100;
  const inProfit = (typed: number) => (getsVatBack && !unitCostVatOnTop ? typed / costRate : !getsVatBack && unitCostVatOnTop ? typed * costRate : typed);
  const [orders, costs, rules, payments, returnLosses, adRows, rates, arrivals] = await Promise.all([
    prisma.order.findMany({ where: { storeId, isTest: false }, include: { lineItems: true, refunds: { include: { lineItems: true } }, paymentGateways: true, courierShipments: true } }),
    prisma.variantCost.findMany({ where: { variant: { product: { storeId } } } }),
    prisma.paymentFeeRule.findMany({ where: { storeId } }),
    prisma.paymentGatewayTransaction.findMany({ where: { storeId, status: 'PAID', kind: 'TRANSACTION' } }),
    prisma.returnLossCost.findMany({ where: { storeId, confirmedAt: { not: null } } }),
    prisma.advertisingDailyMetric.findMany({ where: { level: 'AD' } }),
    prisma.fxRate.findMany(),
    prisma.stockPurchase.findMany({ where: { storeId, status: 'RECEIVED' }, include: { lines: true } }),
  ]);
  // An account abroad: its spend counts at the rate of the day, or the last one before it on a weekend.
  const rateOn = (currency: string, date: Date) => (currency === 'store' ? 1 : n(rates.filter((r) => r.base === currency && r.rateDate <= date).sort((a, b) => b.rateDate.getTime() - a.rateDate.getTime())[0]!.rate));
  const { currencyCode } = await prisma.store.findUniqueOrThrow({ where: { id: storeId } });
  const ads = adRows.map((m) => ({ ...m, spend: n(m.spend) * rateOn(m.currency === currencyCode ? 'store' : m.currency!, m.date) }));
  // What a unit costs since a stock order arrived: its price with freight and customs, averaged with what was left (COST_MODEL). One product has one.
  const arrived = new Map(
    arrivals.flatMap((p) => {
      const line = p.lines[0]!;
      if (p.lines.length !== 1 || line.variantId === null || line.unitCost === null) return [];
      const paid = line.units * n(line.unitCost) + n(p.freightAmount) + n(p.customsAmount);
      const bought = getsVatBack ? paid - n(p.vatAmount) : paid;
      const old = inProfit(n(costs.find((c) => c.variantId === line.variantId)!.amount));
      return [[line.variantId, { from: p.receivedDate!, unit: (line.stockBefore! * old + bought) / (line.stockBefore! + line.units), old }] as const];
    }),
  );
  return {
    arrived, returnLosses, ads,
    orders: orders.map((o) => {
      const refunded = o.refunds.flatMap((r) => r.lineItems);
      const vatOf = (lines: unknown) => add((lines as Array<{ priceSet: { shopMoney: { amount: string } } }> | null) ?? [], (t) => n(t.priceSet.shopMoney.amount));
      const out = o.courierShipments.filter((s) => ['FORWARD', 'EXCHANGE'].includes(s.kind) && s.status !== 'CANCELLED');
      const last = out.at(-1);
      const back = o.courierShipments.find((s) => ['RETURN_TO_SENDER', 'CUSTOMER_RETURN'].includes(s.kind) && s.status === 'RETURNED');
      const outcome = back ? 'NOT_DELIVERED' : last?.status === 'DELIVERED' ? 'DELIVERED' : 'PENDING';
      const methods = o.paymentGateways.map((g) => g.gatewayKey);
      // Money given back without an item: what is left without its shipping. A refund whose shipping was never read is of a month long ago.
      const loose = add(o.refunds.filter((r) => r.lineItems.length === 0 && r.shippingSubtotal !== null), (r) => n(r.totalRefunded) - n(r.shippingSubtotal) - n(r.shippingTax));
      const refund = add(refunded, (l) => n(l.subtotal)) + loose;
      const fees = add(o.paymentGateways, (g) => {
        // A payment that came without its fee says nothing about it: the store's own rule is used.
        const paid = payments.filter((p) => p.orderId === o.id && p.feeAmount !== null);
        if (['paymob', 'kashier'].includes(g.gatewayKey) && paid.length > 0) return add(paid, (p) => n(p.feeAmount) - (getsVatBack ? n(p.feeVatAmount) : 0));
        if (g.gatewayKey === 'cash_on_delivery' && out.length > 0) return add(out, (s) => n(s.codFeeAmount));
        const rule = rules.find((r) => r.gatewayKey === g.gatewayKey);
        return rule ? ((g.amount === null ? n(o.currentTotalAmount) + refund : n(g.amount)) * n(rule.percent)) / 100 + n(rule.fixedAmount) : 0;
      });
      return {
        id: o.id, name: o.name, total: n(o.currentTotalAmount), status: o.displayFulfillmentStatus,
        lines: o.lineItems.map((l) => ({
          title: l.title, units: l.quantity, back: add(refunded.filter((r) => r.orderLineItemId === l.id), (r) => r.quantity),
          money: n(l.discountedTotal) - add(refunded.filter((r) => r.orderLineItemId === l.id), (r) => n(r.subtotal)) - (o.taxesIncluded ? vatOf(l.taxLines) : 0) * (getsVatBack ? 1 : 0),
        })),
        variants: o.lineItems.map((l) => l.variantId), placed: day(o.shopifyCreatedAt), cancelled: o.cancelledAt !== null, outcome, methods, out, back,
        counted: outcome === 'PENDING' ? null : day((back ?? last)!.statusOccurredAt!),
        gross: add(o.lineItems, (l) => n(l.originalTotal)),
        discounts: add(o.lineItems, (l) => n(l.originalTotal) - n(l.discountedTotal)),
        refunds: refund,
        // VAT of the lines as sold. `vatNow` is Shopify's own figure of the whole order after refunds, shipping included.
        vat: o.taxesIncluded ? add(o.lineItems, (l) => vatOf(l.taxLines)) : 0,
        vatNow: o.taxesIncluded ? n(o.currentTotalTaxAmount) : 0,
        shipping: n(o.currentShippingAmount), shippingVat: o.taxesIncluded ? n(o.currentShippingTaxAmount) : 0,
        cogs: add(o.lineItems, (l) => {
          const cost = costs.find((c) => c.variantId === l.variantId && c.effectiveFrom <= o.shopifyCreatedAt && (c.effectiveUntil === null || o.shopifyCreatedAt < c.effectiveUntil));
          const restocked = add(refunded.filter((r) => r.orderLineItemId === l.id && r.restocked), (r) => r.quantity);
          const stock = arrived.get(l.variantId ?? '');
          return (stock && day(o.shopifyCreatedAt) >= stock.from ? stock.unit : inProfit(n(cost?.amount))) * (l.quantity - restocked);
        }),
        fees,
        shippingCost: add(out, (s) => n(s.shippingFeeAmount)),
      };
    }),
  };
}

for (const scenario of ['no-courier', 'courier'] as const) {
  describe(`the calculations, worked out a second time from the rows (${scenario})`, () => {
    const courier = scenario === 'courier';
    let dataset: Awaited<ReturnType<typeof createDemoDataset>>;
    let hand: Awaited<ReturnType<typeof byHand>>;
    const mockBilling = () => {
      const billing = { effectivePlan: 'PRO', accessActive: true, entitlements: STRIDE_PLAN_CATALOG.PRO, essentialsAdProvider: 'TIKTOK' };
      vi.spyOn(billingService, 'requireActive').mockResolvedValue(billing as never);
      vi.spyOn(billingService, 'requireAdProviderReadOnly').mockResolvedValue(billing as never);
    };
    const demo = <T>(work: () => T) => demoContext.run({ client: dataset.client }, work);
    beforeEach(mockBilling);
    beforeAll(async () => {
      mockBilling();
      dataset = await createDemoDataset(catalog, new Date(), scenario);
      hand = await demo(byHand);
    }, 180_000);
    afterAll(async () => {
      await dataset?.close();
    });
    /** The orders whose sale, and whose costs, count between two days. */
    const counted = (from: string, to: string) => {
      const inside = (date: string | null) => date !== null && date >= from && date <= to;
      const sales = hand.orders.filter((o) => !o.cancelled && (courier ? o.outcome === 'DELIVERED' && inside(o.counted) : inside(o.placed)));
      return { sales, costs: courier ? hand.orders.filter((o) => inside(o.counted) && !(o.cancelled && o.outcome !== 'NOT_DELIVERED')) : sales };
    };

    it('a stock order that arrived changed what a product costs, and the orders since then use it', () => {
      const [[variantId, stock]] = [...hand.arrived] as [[string, { from: string; unit: number; old: number }]];
      expect(hand.arrived.size).toBe(1);
      expect(stock.unit).toBeGreaterThan(stock.old * 1.05);
      expect(hand.orders.some((o) => o.variants.includes(variantId) && o.placed >= stock.from)).toBe(true);
      expect(hand.orders.some((o) => o.variants.includes(variantId) && o.placed < stock.from)).toBe(true);
    });

    it('Money: every line of every day of 30 days, and the days add up to the total', async () =>
      demo(async () => {
        const money = await moneyService.read(storeId, { days: 30, groupBy: 'day', compare: false });
        for (const { from, to, statement } of [...money.buckets, { from: money.range.from, to: money.range.to, statement: money.total }]) {
          const { sales, costs } = counted(from, to);
          const vat = courier ? add(sales, (o) => o.vat) : 0;
          const mine = {
            orders: sales.length,
            grossSales: add(sales, (o) => o.gross), discounts: add(sales, (o) => o.discounts), refunds: add(sales, (o) => o.refunds),
            netSales: add(sales, (o) => o.gross - o.discounts - o.refunds) - vat,
            shippingCharged: add(sales, (o) => o.shipping - (courier ? o.shippingVat : 0)),
            productCosts: add(sales, (o) => o.cogs), fees: add(costs, (o) => o.fees),
            adSpend: add(hand.ads.filter((m) => m.date.toISOString().slice(0, 10) >= from && m.date.toISOString().slice(0, 10) <= to), (m) => n(m.spend)),
            // The bill of each ad platform has 14% VAT on top: a cost only where the business does not get it back.
            adVat: courier ? 0 : 0.14 * add(hand.ads.filter((m) => m.date.toISOString().slice(0, 10) >= from && m.date.toISOString().slice(0, 10) <= to), (m) => n(m.spend)),
            returnLoss: add(hand.returnLosses.filter((c) => day(c.confirmedAt!) >= from && day(c.confirmedAt!) <= to), (c) => n(c.amount)),
            ...(courier ? { shippingCost: add(costs, (o) => o.shippingCost) } : {}),
          };
          const { revenue, costs: line } = statement;
          const app: Record<string, number> = {
            orders: statement.orders, grossSales: revenue.grossSales.knownAmount, discounts: revenue.discounts.knownAmount, refunds: revenue.refunds.knownAmount, netSales: revenue.netRevenue.knownAmount,
            shippingCharged: revenue.shippingCharged.knownAmount, productCosts: line.cogs.knownAmount, fees: line.paymentFees.knownAmount, adSpend: statement.adSpend.knownAmount, adVat: statement.adVat?.knownAmount ?? 0, returnLoss: line.returnLoss.knownAmount,
            ...(courier ? { shippingCost: line.shippingCost.knownAmount } : {}),
          };
          for (const [key, value] of Object.entries(mine)) expect(app[key], `${key} ${from}..${to}`).toBeCloseTo(value, 1);
          const { cogs, shippingCost, paymentFees, otherCosts, returnLoss } = line;
          const profit = revenue.netRevenue.knownAmount + revenue.shippingCharged.knownAmount - add([cogs, shippingCost, paymentFees, otherCosts, returnLoss, statement.adSpend, ...(statement.adVat ? [statement.adVat] : []), statement.fixedCosts, statement.oneOffExpenses], (l) => l.knownAmount);
          expect(statement.netProfit.knownAmount, `net profit ${from}..${to}`).toBeCloseTo(profit, 1);
        }
        expect(add(money.buckets, (b) => b.statement.netProfit.knownAmount)).toBeCloseTo(money.total.netProfit.knownAmount, 1);
      }));

    /** The expenses of the last whole month, each with what it costs the business. */
    const expensesByHand = async () => {
      const month = lastMonth();
      const { getsVatBack } = await prisma.store.findUniqueOrThrow({ where: { id: storeId } });
      expect(getsVatBack).toBe(courier);
      const rows = await prisma.expense.findMany({ where: { storeId, kind: 'EXPENSE', voidedAt: null }, include: { versions: true, payments: true } });
      // Stock that was lost or damaged is a cost of the month: at the cost that was typed, else at what the product cost that day.
      const lost = (await prisma.stockLoss.findMany({ where: { storeId, voidedAt: null } })).filter((l) => l.date.slice(0, 7) === month).map((l) => {
        const stock = hand.arrived.get(l.variantId);
        return { name: `Lost ${l.id}`, once: true, cost: l.units * (!l.costTyped && stock && l.date >= stock.from ? stock.unit : n(l.unitCost)), vat: 0 };
      });
      return lost.concat(rows.flatMap((e) => {
        const starts = e.startDate.slice(0, 7), covers = e.coversMonth === 'BEFORE' ? addDateDays(`${starts}-01`, -1).slice(0, 7) : starts;
        if (covers > month || (e.endDate !== null && e.endDate.slice(0, 7) < month) || (e.repeat === 'ONCE' && starts !== month)) return [];
        const [version] = e.versions;
        const paid = e.payments.find((p) => p.periodStart.slice(0, 7) === month);
        if (paid?.skipped) return [];
        const whole = n(paid?.paidAmount ?? paid?.plannedAmount ?? version!.amount);
        const rate = 1 + n(e.vatPercent) / 100;
        const cost = getsVatBack ? (e.vatOnTop ? whole : whole / rate) : e.vatOnTop ? whole * rate : whole;
        return [{ name: e.name, once: e.repeat === 'ONCE', cost: e.repeat === 'YEARLY' ? cost / 12 : cost, vat: whole - cost }];
      }));
    };

    it('expenses of the last whole month: spread over the months they cover, and with VAT only where the business does not get it back', async () =>
      demo(async () => {
        const month = lastMonth();
        const mine = await expensesByHand();
        expect(mine.length).toBeGreaterThan(4);
        // One store has VAT that comes off, the other VAT that is added.
        expect(mine.some((e) => (courier ? e.vat > 1 : e.vat < -1))).toBe(true);
        const statement = await profitAndLossService.read(storeId, { month, figures: 'now' } as never);
        const lines = statement.lines.filter((l) => l.key.startsWith('expense:'));
        expect(add(lines, (l) => l.knownAmount)).toBeCloseTo(add(mine, (e) => e.cost), 1);
      }));

    it('VAT: collected on the sales of the month; where it is still inside sales, Money and the statement say how much', async () =>
      demo(async () => {
        const statement = await profitAndLossService.read(storeId, { month: lastMonth(), figures: 'now' } as never);
        const { sales } = counted(statement.range.from, statement.range.to);
        const inside = add(sales, (o) => o.vatNow);
        const vat = await vatService.read(storeId, { month: lastMonth() } as never);
        expect(vat.collected.knownAmount).toBeCloseTo(inside, 1);
        const note = statement.lines.find((l) => l.key === 'netProfit')!.notes.find((item) => item.code === 'VAT_IN_SALES');
        if (courier) expect(note).toBeUndefined();
        else {
          expect(note!.amount).toBeCloseTo(inside, 1);
          expect(note!.count).toBe(sales.filter((o) => o.vatNow > 0).length);
        }
      }));

    it('the profit on the page of one order is the one the profit statement counts', async () =>
      demo(async () => {
        const list = await profitAndLossService.orders(storeId, { month: lastMonth(), page: 1, limit: 1000, show: 'all', sort: 'date', direction: 'desc' } as never);
        // Every 12th, and one of each kind that is counted in another way.
        const picked = list.orders.filter((o, i) => i % 12 === 0 || o === list.orders.find((x) => x.delivery === o.delivery) || o === list.orders.find((x) => x.amounts.refunds !== 0));
        expect(picked.length).toBeGreaterThan(10);
        for (const { name: _name, ...order } of picked) {
          const { profit } = await orderDetailService.read(storeId, order.orderId);
          expect(profit).toMatchObject({ state: 'AVAILABLE', data: { currency: 'USD', row: order } });
        }
        const waiting = hand.orders.find((o) => courier && !o.cancelled && o.outcome === 'PENDING' && o.out.length > 0);
        if (waiting) {
          const { profit } = await orderDetailService.read(storeId, waiting.id);
          expect(profit).toMatchObject({ state: 'AVAILABLE', data: { row: { delivery: 'PENDING' } } });
        }
        const cancelled = hand.orders.find((o) => o.cancelled && o.outcome !== 'NOT_DELIVERED');
        if (cancelled) expect((await orderDetailService.read(storeId, cancelled.id)).profit).toMatchObject({ state: 'UNAVAILABLE', code: 'NOT_COUNTED' });
      }), 60_000);

    // ---- reports and exports: what leaves the app (docs/REPORTS.md, docs/EXPORTS.md) ----
    type Line = { key: string; label: string; value: number | null; previous: number | null };
    type Kept = { currency?: string; lines: Line[]; netProfit: Line; marginPct: number | null };
    const inside = (from: string, to: string) => (date: string) => date >= from && date <= to;
    /** The lines of "What you kept" that come from orders and ads. */
    const keptByHand = (from: string, to: string): Record<string, number> => {
      const { sales, costs } = counted(from, to);
      const spend = add(hand.ads.filter((m) => inside(from, to)(m.date.toISOString().slice(0, 10))), (m) => m.spend);
      return {
        netRevenue: add(sales, (o) => o.gross - o.discounts - o.refunds - (courier ? o.vat : 0)), shippingCharged: add(sales, (o) => o.shipping - (courier ? o.shippingVat : 0)), cogs: add(sales, (o) => o.cogs),
        paymentFees: add(costs, (o) => o.fees), returnLoss: add(hand.returnLosses.filter((c) => inside(from, to)(day(c.confirmedAt!))), (c) => n(c.amount)),
        adSpend: spend, ...(courier ? { shippingCost: add(costs, (o) => o.shippingCost) } : { adVat: 0.14 * spend }),
      };
    };
    const checkKept = (kept: Kept, from: string, to: string, before: { from: string; to: string } | null) => {
      const mine = keptByHand(from, to);
      const previous = before ? keptByHand(before.from, before.to) : null;
      for (const [key, value] of Object.entries(mine)) {
        const line = kept.lines.find((l) => l.key === key);
        // A cost of 0 in both periods has no line.
        expect(line?.value ?? 0, `${key} ${from}..${to}`).toBeCloseTo(value, 1);
        // Two months ago has sales of a product without a cost: that period's product costs are Unknown, not lower.
        if (previous && line && !(key === 'cogs' && line.previous === null)) expect(line.previous, `${key} before`).toBeCloseTo(previous[key]!, 1);
      }
      const value = (key: string) => kept.lines.find((l) => l.key === key)?.value ?? 0;
      const left = value('netRevenue') + value('shippingCharged') - add(kept.lines.filter((l) => !['netRevenue', 'shippingCharged'].includes(l.key)), (l) => l.value!);
      expect(kept.netProfit.value).toBeCloseTo(left, 1);
      expect(kept.marginPct).toBeCloseTo((left / value('netRevenue')) * 100, 0);
    };
    const week = () => periodFor('WEEKLY', new Date(), TIME_ZONE);
    const month = () => ({ from: `${lastMonth()}-01`, to: addDateDays(`${day(new Date()).slice(0, 7)}-01`, -1) });
    const preview = async <T>(type: string, period: { from: string; to: string }) => {
      const snapshot = await reportService.preview(storeId, { type, ...period });
      const email = buildReportEmail({ snapshot, linkUrl: null, pdfAttached: false, unsubscribeUrl: null, openUrl: 'https://app.example' });
      return { snapshot, email, content: snapshot.content as T };
    };

    it('the weekly and monthly review: profit, headline, best sellers and delivery', async () =>
      demo(async () => {
        for (const [type, period] of [['WEEKLY_REVIEW', week()], ['MONTHLY_REVIEW', month()]] as const) {
          const { content } = await preview<{ review: { comparison: { from: string; to: string; complete: boolean }; headline: Array<{ key: string; value: number | null }>; profit: Kept; topProducts: Array<{ title: string; unitsSold: number; netRevenue: number }>; delivery: { summary?: string } } }>(type, period);
          const { comparison, headline, profit, topProducts, delivery } = content.review;
          checkKept(profit, period.from, period.to, comparison.complete ? comparison : null);
          if (type === 'WEEKLY_REVIEW') expect(comparison.complete).toBe(true);
          // How much of the month before the demo has depends on the day. A handful of orders is not compared with.
          const placedIn = (from: string, to: string) => hand.orders.filter((o) => !o.cancelled && (courier ? o.outcome === 'DELIVERED' && o.counted !== null && inside(from, to)(o.counted) : inside(from, to)(o.placed))).length;
          if (placedIn(comparison.from, comparison.to) * 10 < placedIn(period.from, period.to)) expect(comparison.complete).toBe(false);
          if (type === 'MONTHLY_REVIEW') {
            const expenses = await expensesByHand();
            const cost = (key: string) => profit.lines.find((l) => l.key === key)?.value ?? 0;
            expect(cost('oneOffExpenses')).toBeCloseTo(add(expenses.filter((e) => e.once), (e) => e.cost), 1);
            expect(cost('fixedCosts')).toBeCloseTo(add(expenses.filter((e) => !e.once), (e) => e.cost), 1);
          }
          const placed = hand.orders.filter((o) => !o.cancelled && inside(period.from, period.to)(o.placed));
          const sales = add(placed, (o) => o.gross - o.discounts - o.refunds - (courier ? o.vat : 0));
          const spend = keptByHand(period.from, period.to).adSpend!;
          // The average order is before returns, as Shopify counts it.
          const mine: Record<string, number> = { revenue: sales, orders: placed.length, aov: (sales + add(placed, (o) => o.refunds)) / placed.length, adSpend: spend, blendedRoas: sales / spend };
          for (const [key, value] of Object.entries(mine)) expect(headline.find((m) => m.key === key)!.value, `${type} ${key}`).toBeCloseTo(value, 1);
          // Units and money of the same orders: the delivered ones once a courier says which those are.
          const { sales: rows } = counted(period.from, period.to);
          const lines = rows.flatMap((o) => o.lines);
          const titles = [...new Set(lines.map((l) => l.title))];
          const ranked = titles.map((title) => ({ title, units: add(lines.filter((l) => l.title === title), (l) => l.units - (courier ? l.back : 0)), money: add(lines.filter((l) => l.title === title), (l) => l.money) })).sort((a, b) => b.money - a.money);
          expect(topProducts).toHaveLength(5);
          topProducts.forEach((p, i) => {
            expect(p.title).toBe(ranked[i]!.title);
            expect(p.unitsSold, `${type} ${p.title} units`).toBe(ranked[i]!.units);
            expect(p.netRevenue, `${type} ${p.title}`).toBeCloseTo(ranked[i]!.money, 1);
          });
          if (courier) {
            const finished = placed.filter((o) => o.outcome !== 'PENDING');
            expect(delivery.summary).toContain(`Of ${finished.length} orders with a final result, ${finished.filter((o) => o.outcome === 'DELIVERED').length} (`);
          }
        }
      }), 60_000);

    it('the money summary (the morning brief too): profit first, then the orders and where they stand', async () =>
      demo(async () => {
        const yesterday = addDateDays(day(new Date()), -1);
        for (const period of [week(), { from: yesterday, to: yesterday }]) {
          const { content, email } = await preview<{ money: Kept & { comparison: { from: string; to: string; complete: boolean } }; commerce: { orders: { total: number }; revenue: { byState: Record<string, { orders: number; amount: number }> } } }>('MONEY_SUMMARY', period);
          expect(content.money.comparison.complete).toBe(true);
          checkKept(content.money, period.from, period.to, content.money.comparison);
          const placed = hand.orders.filter((o) => !o.cancelled && inside(period.from, period.to)(o.placed));
          const { byState } = content.commerce.revenue;
          const of = (state: string) => ({ orders: byState[state]?.orders ?? 0, amount: byState[state]?.amount ?? 0 });
          if (courier) {
            expect(of('DELIVERED').orders).toBe(placed.filter((o) => o.outcome === 'DELIVERED').length);
            expect(of('DELIVERED').amount).toBeCloseTo(add(placed.filter((o) => o.outcome === 'DELIVERED'), (o) => o.total), 1);
            expect(of('PENDING_UNVERIFIED').amount).toBeCloseTo(add(placed.filter((o) => o.outcome === 'PENDING'), (o) => o.total), 1);
          } else expect(of('ASSUMED')).toEqual({ orders: placed.length, amount: expect.closeTo(add(placed, (o) => o.total), 1) });
          // What the reader gets says so, and nothing that is only for the program.
          for (const words of ['What you kept', 'Net sales: $', 'Net profit: ', 'Orders placed']) expect(email.text).toContain(words);
          expect(email.text).not.toMatch(/Contract version|Demand|Assumed|Timezone/);
        }
      }), 60_000);

    it('the delivery summary: the counts in Shopify and the results of the courier', async () =>
      demo(async () => {
        const period = week();
        const { content, email } = await preview<{ fulfilment: { orders: number; fulfilled: number }; courierOutcomes?: { outcomes: { final: number; delivered: number; returnedToOrigin: number; cashAtRisk: { byCurrency: Array<{ amount: number }> } } } }>('DELIVERY_SUMMARY', period);
        const placed = hand.orders.filter((o) => inside(period.from, period.to)(o.placed));
        expect(content.fulfilment.orders).toBe(placed.length);
        expect(content.fulfilment.fulfilled).toBe(placed.filter((o) => !o.cancelled && o.status === 'FULFILLED').length);
        if (!courier) return void expect(content.courierOutcomes).toBeUndefined();
        const { outcomes } = content.courierOutcomes!;
        const live = placed.filter((o) => !(o.cancelled && o.outcome !== 'NOT_DELIVERED'));
        expect(outcomes.delivered).toBe(live.filter((o) => o.outcome === 'DELIVERED').length);
        expect(outcomes.final).toBe(live.filter((o) => o.outcome !== 'PENDING').length);
        expect(email.text).toContain(`Orders with a final result: ${outcomes.final} of ${live.length}`);
        expect(email.text).toMatch(/Delivered and kept: \d+(\.\d)?% \(\d+ orders\)/);
      }));

    it('the profit and loss report is the page of that month, closed figures and all', async () =>
      demo(async () => {
        const { content, email } = await preview<{ profitAndLoss: { lines: Array<{ key: string; label: string; kind: string; amount: number | null }> } }>('PROFIT_AND_LOSS', month());
        const page = await profitAndLossService.read(storeId, { month: lastMonth() });
        const { lines } = content.profitAndLoss;
        expect(lines.map((l) => [l.key, l.amount])).toEqual(page.lines.map((l) => [l.key, l.amount]));
        const amount = (key: string) => lines.find((l) => l.key === key)?.amount ?? 0;
        const mine = keptByHand(month().from, month().to);
        for (const [line, key] of [['netSales', 'netRevenue'], ['shippingCharged', 'shippingCharged'], ['productCosts', 'cogs'], ['paymentFees', 'paymentFees'], ['returnLosses', 'returnLoss'], ...(courier ? [['shippingCost', 'shippingCost']] : [['adVat', 'adVat']])] as Array<[string, string]>)
          expect(amount(line), line).toBeCloseTo(mine[key]!, 1);
        expect(add(lines.filter((l) => l.key.startsWith('ads:')), (l) => l.amount!)).toBeCloseTo(mine.adSpend!, 1);
        const costs = lines.filter((l) => l.kind !== 'TOTAL' && ['productCosts', 'shippingCost', 'paymentFees', 'returnLosses', 'otherOrderCosts', 'adVat'].includes(l.key) || /^(ads|expense):/.test(l.key));
        expect(amount('netProfit')).toBeCloseTo(amount('netSales') + amount('shippingCharged') - add(costs, (l) => l.amount!), 1);
        expect(email.text).toContain('This month was closed on');
      }));

    it('the ads, product, customer and stock reports and the month-end pack', async () =>
      demo(async () => {
        type Shown = { figures: Array<{ key: string; value: number | null; atLeast: boolean }>; tables: Array<{ key: string; rows: Array<{ label: string; values: Array<number | string | null> }>; more: number }> };
        const of = (sheet: Shown) => ({
          figure: (key: string) => sheet.figures.find((f) => f.key === key)!.value!,
          rows: (key: string) => { const found = sheet.tables.find((t) => t.key === key)!; expect(found.more, `${key} is whole`).toBe(0); return found.rows; },
        });
        const cell = (rows: Array<{ values: Array<number | string | null> }>, i: number) => add(rows, (r) => (typeof r.values[i] === 'number' ? r.values[i] : 0));
        const { from, to } = week();
        const mine = keptByHand(from, to);
        const { sales } = counted(from, to);

        const ads = of((await preview<{ adsReport: Shown }>('ADS_REPORT', week())).content.adsReport);
        expect(ads.figure('spend')).toBeCloseTo(mine.adSpend!, 1);
        expect(ads.figure('sales')).toBeCloseTo(mine.netRevenue!, 1);
        expect(ads.figure('salesPerSpend')).toBeCloseTo(mine.netRevenue! / mine.adSpend!, 1);
        expect(ads.figure('costPerOrder')).toBeCloseTo(mine.adSpend! / sales.length, 1);
        // The channels and the campaigns are the same money, split in two ways.
        expect(cell(ads.rows('channels'), 0)).toBeCloseTo(mine.adSpend!, 0);
        expect(cell(ads.rows('campaigns'), 0)).toBeCloseTo(mine.adSpend!, 0);

        const products = of((await preview<{ productReport: Shown }>('PRODUCT_REPORT', week())).content.productReport);
        const kept = products.rows('products');
        expect(products.figure('sales')).toBeCloseTo(mine.netRevenue!, 0);
        expect(cell(kept, 2)).toBeCloseTo(products.figure('sales'), 0);
        expect(cell(kept, 0)).toBeCloseTo(products.figure('grossProfit'), 0);
        expect(products.figure('grossProfit')).toBeCloseTo(add(sales, (o) => add(o.lines, (l) => l.money)) - mine.cogs!, 0);

        const customers = of((await preview<{ customerReport: Shown }>('CUSTOMER_REPORT', month())).content.customerReport);
        const inMonth = counted(month().from, month().to).sales.length;
        expect(customers.figure('new') + customers.figure('returning')).toBe(customers.figure('customers'));
        // Customers count by the day an order was placed, also with a courier.
        if (!courier) expect(cell(customers.rows('kinds'), 0)).toBe(inMonth);

        const stock = of((await preview<{ stockReport: Shown }>('STOCK_REPORT', week())).content.stockReport);
        expect(cell(stock.rows('order'), 2)).toBeCloseTo(stock.figure('orderCost'), 0);
        expect(cell(stock.rows('slow'), 1)).toBeCloseTo(stock.figure('slow'), 0);

        const pack = await preview<{ profitAndLoss: { lines: unknown[] }; monthCosts: Shown; owedMoney: Shown }>('MONTH_END_PACK', month());
        const costs = of(pack.content.monthCosts), owed = of(pack.content.owedMoney);
        const inMonthKept = keptByHand(month().from, month().to), expenses = await expensesByHand();
        const byHandTotal = add(['cogs', 'paymentFees', 'returnLoss', 'adSpend', ...(courier ? ['shippingCost'] : ['adVat'])], (key) => inMonthKept[key]!) + add(expenses, (e) => e.cost);
        // Two costs the rows do not give by hand: the rate per order without a courier, and what a cost rule adds to an order.
        const byRule = add(costs.rows('kinds').filter((r) => r.label === 'Other costs of orders' || (!courier && r.label === 'Shipping and courier fees')), (r) => r.values[0] as number);
        expect(costs.figure('inProfit')).toBeCloseTo(byHandTotal + byRule, 0);
        expect(cell(costs.rows('kinds'), 0)).toBeCloseTo(costs.figure('inProfit'), 0);
        expect(cell(owed.rows('youOwe'), 0)).toBeCloseTo(owed.figure('youOwe'), 1);
        // An amount that is known in part stands in the words under its line.
        const parts = add(owed.rows('toYou'), (r) => Number(/At least \$([\d,.]+\d)/.exec((r as { detail?: string | null }).detail ?? '')?.[1]?.replace(/,/g, '') ?? 0));
        expect(cell(owed.rows('toYou'), 0) + parts).toBeCloseTo(owed.figure('owedToYou'), 0);
        // The accountant sees the statement and what is behind it, and never who earns what.
        for (const words of ['Net profit', 'Every bill, without salaries', 'Who owes what']) expect(pack.email.text).toContain(words);
        const salaries = await prisma.expense.findMany({ where: { storeId, kind: 'EXPENSE', salaryId: { not: null } } });
        expect(salaries.length).toBeGreaterThan(0);
        for (const { name } of salaries) expect(JSON.stringify(pack.content.monthCosts)).not.toContain(name);
      }), 60_000);

    it('the files: every row and every sum, to the cent', async () =>
      demo(async () => {
        const file = async (dataset: string, query: Record<string, unknown>) => {
          const { chunks, total } = await exportService.table(storeId, dataset, 'csv', query);
          const parts: Buffer[] = [];
          for await (const chunk of chunks()) parts.push(chunk);
          // None of the demo's names has a comma beside a quote, so a simple reader is enough.
          const [head, ...rows] = Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/, '').trim().split('\r\n').map((line) => [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1]!.replace(/^"|"$/g, '')));
          expect(rows).toHaveLength(total);
          for (const cell of rows.flat()) expect(cell).not.toMatch(/^-?\d+\.\d{3,}$/);
          const at = (name: string) => head!.indexOf(name);
          return { rows, cell: (row: string[], name: string) => row[at(name)]!, sum: (name: string) => add(rows, (r) => n(r[at(name)] || 0)) };
        };
        const { from, to } = month();
        const { sales, costs } = counted(from, to);

        const statement = await file('profit-and-loss', { month: lastMonth() });
        const line = (key: string) => n(statement.cell(statement.rows.find((r) => r[0] === key)!, 'Amount'));
        expect(line('netSales')).toBeCloseTo(keptByHand(from, to).netRevenue!, 1);

        // Every order of the month: they add up to the lines of the statement.
        const orders = await file('profit-and-loss-orders', { month: lastMonth(), show: 'all' });
        expect(new Set(orders.rows.map((r) => r[0]))).toEqual(new Set([...sales, ...costs].map((o) => o.name)));
        // Each order is rounded to the cent, so a sum may be off by half a cent an order.
        const near = (name: string, key: string) => expect(Math.abs(orders.sum(name) - line(key)), name).toBeLessThan(0.005 * orders.rows.length + 0.02);
        for (const [name, key] of [['Gross sales', 'grossSales'], ['Discounts', 'discounts'], ['Net sales', 'netSales'], ['Product costs', 'productCosts'], ['Shipping charged', 'shippingCharged'], ['Shipping cost', 'shippingCost'], ['Payment fees', 'paymentFees']] as const) near(name, key);

        const everyOrder = await file('orders', {});
        const stored = await prisma.order.findMany({ where: { storeId } });
        expect(everyOrder.rows).toHaveLength(stored.length);
        expect(everyOrder.sum('Total')).toBeCloseTo(add(stored, (o) => n(o.currentTotalAmount)), 1);

        const expenses = await file('expenses', {});
        expect(expenses.sum('Amount per payment')).toBeGreaterThan(0);
        expect(expenses.rows).toHaveLength(await prisma.expense.count({ where: { storeId, voidedAt: null } }));
        const products = await file('products', {});
        expect(products.sum('Available')).toBeCloseTo(add(await prisma.inventoryLevelCurrent.findMany(), (l) => n(l.available)), 0);
      }), 60_000);

    if (courier)
      it('cash and refusals: one parcel on its way back brings no cash and is refused on every screen', async () =>
        demo(async () => {
          const live = hand.orders.filter((o) => !o.cancelled && o.methods.includes('cash_on_delivery') && o.out.at(-1) && o.out.at(-1)!.status !== 'DELIVERED');
          const comingBack = (o: (typeof live)[number]) => o.out.at(-1)!.status === 'DELIVERY_FAILED' && (o.back !== undefined || returning.has(o.id));
          const returning = new Set((await prisma.courierShipment.findMany({ where: { storeId, kind: 'RETURN_TO_SENDER', status: { not: 'CANCELLED' } } })).map((s) => s.linkedOrderId));
          // A parcel without its order is cash the courier still has to collect as well.
          const withoutOrder = add(await prisma.courierShipment.findMany({ where: { storeId, linkedOrderId: null, kind: 'FORWARD' } }), (s) => n(s.codAmount));
          expect(withoutOrder).toBeGreaterThan(0);
          const waiting = withoutOrder + add(live.filter((o) => !comingBack(o)), (o) => add(o.out, (s) => n(s.codAmount)));
          const owed = await whoOwesWhatService.read(storeId);
          expect(owed.owedToYou.payouts.find((p) => p.key === 'cod')!.notCollectedYet!.knownAmount).toBeCloseTo(waiting, 1);
          const { groups } = await rightNowService.read(storeId) as { groups: Array<{ group: string; cashToCollect: { amount: number; shipmentsWithoutAmount: number } }> };
          expect(add(groups, (g) => g.cashToCollect.shipmentsWithoutAmount)).toBe(0);
          expect(groups.find((g) => g.group === 'COMING_BACK')!.cashToCollect.amount).toBe(0);
          expect(add(groups, (g) => g.cashToCollect.amount)).toBeCloseTo(add(live.filter((o) => o.out.at(-1)!.status !== 'DELIVERY_FAILED'), (o) => add(o.out, (s) => n(s.codAmount))) + withoutOrder, 1);

          const range = { days: 30 };
          const outcomes = await courierOutcomesService.read(storeId, range);
          const finished = hand.orders.filter((o) => o.placed >= outcomes.range.from && o.placed <= outcomes.range.to && o.outcome !== 'PENDING' && !(o.cancelled && o.outcome !== 'NOT_DELIVERED'));
          const refused = finished.filter((o) => o.back?.kind === 'RETURN_TO_SENDER');
          expect(outcomes.returnToOriginRate.value).toBeCloseTo(refused.length / finished.length, 3);
          const regions = await adsService.regions(storeId, { from: outcomes.range.from, to: outcomes.range.to, days: 30 });
          expect(add(regions.regions, (r) => (r.delivery as { returned?: number }).returned ?? 0)).toBeGreaterThanOrEqual(refused.filter((o) => !o.cancelled).length);
        }));
  });
}
