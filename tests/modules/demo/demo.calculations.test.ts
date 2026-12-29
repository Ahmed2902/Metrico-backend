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
import { orderDetailService } from '../../../src/modules/orders/index.js';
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
        const paid = payments.filter((p) => p.orderId === o.id);
        if (['paymob', 'kashier'].includes(g.gatewayKey) && paid.length > 0) return add(paid, (p) => n(p.feeAmount) - (getsVatBack ? n(p.feeVatAmount) : 0));
        if (g.gatewayKey === 'cash_on_delivery' && out.length > 0) return add(out, (s) => n(s.codFeeAmount));
        const rule = rules.find((r) => r.gatewayKey === g.gatewayKey);
        return rule ? ((g.amount === null ? n(o.currentTotalAmount) + refund : n(g.amount)) * n(rule.percent)) / 100 + n(rule.fixedAmount) : 0;
      });
      return {
        id: o.id, variants: o.lineItems.map((l) => l.variantId), placed: day(o.shopifyCreatedAt), cancelled: o.cancelledAt !== null, outcome, methods, out, back,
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

    it('expenses of the last whole month: spread over the months they cover, and with VAT only where the business does not get it back', async () =>
      demo(async () => {
        const month = lastMonth();
        const { getsVatBack } = await prisma.store.findUniqueOrThrow({ where: { id: storeId } });
        expect(getsVatBack).toBe(courier);
        const rows = await prisma.expense.findMany({ where: { storeId, kind: 'EXPENSE', voidedAt: null }, include: { versions: true, payments: true } });
        const mine = rows.flatMap((e) => {
          const starts = e.startDate.slice(0, 7), covers = e.coversMonth === 'BEFORE' ? addDateDays(`${starts}-01`, -1).slice(0, 7) : starts;
          if (covers > month || (e.endDate !== null && e.endDate.slice(0, 7) < month) || (e.repeat === 'ONCE' && starts !== month)) return [];
          const [version] = e.versions;
          const paid = e.payments.find((p) => p.periodStart.slice(0, 7) === month);
          if (paid?.skipped) return [];
          const whole = n(paid?.paidAmount ?? paid?.plannedAmount ?? version!.amount);
          const rate = 1 + n(e.vatPercent) / 100;
          const cost = getsVatBack ? (e.vatOnTop ? whole : whole / rate) : e.vatOnTop ? whole * rate : whole;
          return [{ name: e.name, cost: e.repeat === 'YEARLY' ? cost / 12 : cost, vat: whole - cost }];
        });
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

    if (courier)
      it('cash and refusals: one parcel on its way back brings no cash and is refused on every screen', async () =>
        demo(async () => {
          const live = hand.orders.filter((o) => !o.cancelled && o.methods.includes('cash_on_delivery') && o.out.at(-1) && o.out.at(-1)!.status !== 'DELIVERED');
          const comingBack = (o: (typeof live)[number]) => o.out.at(-1)!.status === 'DELIVERY_FAILED' && (o.back !== undefined || returning.has(o.id));
          const returning = new Set((await prisma.courierShipment.findMany({ where: { storeId, kind: 'RETURN_TO_SENDER', status: { not: 'CANCELLED' } } })).map((s) => s.linkedOrderId));
          const waiting = add(live.filter((o) => !comingBack(o)), (o) => add(o.out, (s) => n(s.codAmount)));
          const owed = await whoOwesWhatService.read(storeId);
          expect(owed.owedToYou.payouts.find((p) => p.key === 'cod')!.notCollectedYet!.knownAmount).toBeCloseTo(waiting, 1);
          const { groups } = await rightNowService.read(storeId) as { groups: Array<{ group: string; cashToCollect: { amount: number; shipmentsWithoutAmount: number } }> };
          expect(add(groups, (g) => g.cashToCollect.shipmentsWithoutAmount)).toBe(0);
          expect(groups.find((g) => g.group === 'COMING_BACK')!.cashToCollect.amount).toBe(0);
          expect(add(groups, (g) => g.cashToCollect.amount)).toBeCloseTo(add(live.filter((o) => o.out.at(-1)!.status !== 'DELIVERY_FAILED'), (o) => add(o.out, (s) => n(s.codAmount))), 1);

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
