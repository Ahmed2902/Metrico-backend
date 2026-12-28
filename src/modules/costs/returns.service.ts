import { randomUUID } from 'node:crypto';

import { closedParcelWhere, oneOrderWhere, type OrderTrips, type ReadCourierSales } from '../../lib/closed-parcels.js';
import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import type { ResolvedOrderCosts } from './cost-resolver.js';
import { costService, type CostService } from './cost.service.js';
import { resolveLineEconomics, type LineInput } from './line-economics.js';
import { orderRefund } from '../shopify/index.js';
import { resolveReturnLoss, type ReturnCondition } from './return-loss.js';
import { ReturnsRepository, type ReturnsOrderRow } from './returns.repository.js';
import type { CourierReturnChargeInput, InspectionInput, OpenReturnsQuery, ReturnCostInput } from './returns.schema.js';

const PAGE = 500;
const MAX_ORDERS = 20_000;

const toNum = (value: { toString(): string } | null | undefined): number | null => (value === null || value === undefined ? null : Number(value.toString()));
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

type Costs = Awaited<ReturnType<ReturnsRepository['costs']>>;
type Inspections = Awaited<ReturnType<ReturnsRepository['inspections']>>;

/** Net revenue, COGS reversals and return loss per order and per product (AHM-183). Reads only; the numbers come from the pure engines. */
export class ReturnsService {
  constructor(
    private readonly repository: ReturnsRepository = new ReturnsRepository(),
    private readonly costs: CostService = costService,
    private readonly now: () => Date = () => new Date(),
    private courierSales: ReadCourierSales | null = null,
  ) {}

  /** Handed in by the composition root: the modules that know the courier depend on this one. */
  useCourierSales(read: ReadCourierSales) {
    this.courierSales = read;
  }

  private async store(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  private async assembled(storeId: string, currency: string, orders: ReturnsOrderRow[], setting?: boolean) {
    return (await this.assembledWithCosts(storeId, currency, orders, setting)).map((r) => r.view);
  }

  /** `setting` is the store's return default, read once by a caller of several pages so one answer never uses both. */
  private async assembledWithCosts(storeId: string, currency: string, orders: ReturnsOrderRow[], setting?: boolean) {
    if (orders.length === 0) return [];
    const ids = orders.map((o) => o.id);
    const backInStock = setting ?? (await this.repository.setting(storeId)).backInStockUnlessLost;
    const feeOpen = backInStock ? await this.repository.unknownReturnFee(storeId, ids) : new Set<string>();
    const [resolved, inspections, costs] = await Promise.all([
      this.costs.resolveBatch(storeId, currency, orders),
      this.repository.inspections(ids),
      this.repository.costs(ids),
    ]);
    const byOrder = new Map(resolved.map((r) => [r.orderId, r.costs]));
    return orders.map((order) => {
      const resolvedCosts = byOrder.get(order.id)!;
      return { view: this.one(order, currency, resolvedCosts, inspections, costs, backInStock && !feeOpen.has(order.id)), resolvedCosts };
    });
  }

  /** Line economics and resolved costs for specific orders, exactly as the Money statement reads them (AHM-241 facts). */
  async economicsForOrders(storeId: string, orderIds: string[]) {
    if (orderIds.length === 0) return [];
    const store = await this.store(storeId);
    const orders = await this.repository.ordersByIds(storeId, orderIds);
    const batch = await this.assembledWithCosts(storeId, store.currencyCode, orders);
    return batch.map((b, i) => ({ order: orders[i]!, ...b }));
  }

  /** Every order in a window with its line economics, resolved costs and return loss, dated in the store timezone. */
  async rangeOrders(storeId: string, from: string, to: string, trips?: OrderTrips) {
    const store = await this.store(storeId);
    const window = dateWindow(from, to, store.ianaTimezone);
    const out: Array<{ view: Awaited<ReturnType<ReturnsService['assembled']>>[number]; resolvedCosts: ResolvedOrderCosts; orderDate: string; cancelled: boolean; taxCollected?: number | null }> = [];
    const rule = await this.repository.lineRule(storeId);
    const { backInStockUnlessLost } = await this.repository.setting(storeId);
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.orders(storeId, window.instantFrom, window.instantTo, PAGE, cursor, rule, { ...oneOrderWhere(trips), ...closedParcelWhere(storeId, trips?.closedIn, store.ianaTimezone) });
      if (page.length === 0) break;
      const batch = await this.assembledWithCosts(storeId, store.currencyCode, page, backInStockUnlessLost);
      batch.forEach((b, i) => out.push({ ...b, orderDate: storeDate(page[i]!.shopifyCreatedAt, store.ianaTimezone), cancelled: page[i]!.cancelledAt !== null, ...(rule.withoutTax ? { taxCollected: toNum(page[i]!.currentTotalTaxAmount) } : {}) }));
      cursor = page[page.length - 1]!.id;
      if (out.length >= MAX_ORDERS) {
        truncated = true;
        break;
      }
      if (page.length < PAGE) break;
    }
    return { store, rows: out, truncated, withoutTax: rule.withoutTax };
  }

  /** Return-loss costs recognised (confirmed) in a window, by store-local day. Pending ones are listed separately, never summed in. */
  async returnLossByDay(storeId: string, from: string, to: string) {
    const store = await this.store(storeId);
    const window = dateWindow(from, to, store.ianaTimezone);
    const rows = await this.repository.costsConfirmedBetween(storeId, window.instantFrom, window.instantTo);
    const days = new Map<string, { confirmed: number; foreignCurrency: number }>();
    for (const r of rows) {
      const date = storeDate(r.confirmedAt!, store.ianaTimezone);
      const day = days.get(date) ?? { confirmed: 0, foreignCurrency: 0 };
      if (r.currency === store.currencyCode) day.confirmed = round(day.confirmed + r.amount);
      else day.foreignCurrency += 1;
      days.set(date, day);
    }
    const pending = await this.repository.pendingCostTotal(storeId, store.currencyCode);
    return { days, pending };
  }

  private one(order: ReturnsOrderRow, storeCurrency: string, resolved: ResolvedOrderCosts, inspections: Inspections, costs: Costs, byDefault: boolean) {
    const currency = order.currencyCode ?? storeCurrency;
    const resolvedLines = new Map(resolved.lines.map((l) => [l.lineId, l]));
    const lines: LineInput[] = order.lineItems.map((line) => {
      const cogs = resolvedLines.get(line.id)?.cogs;
      return {
        lineId: line.id,
        productId: line.productId,
        variantId: line.variantId,
        title: line.title,
        sku: line.sku,
        quantity: line.quantity,
        currentQuantity: line.currentQuantity,
        originalTotal: toNum(line.originalTotal),
        netTotal: toNum(line.netTotal),
        ...(order.withoutTax && line.worth ? { worth: line.worth } : {}),
        unitCost: cogs?.unitCost ?? null,
        costSource: cogs?.source ?? null,
        costVersionId: cogs?.versionId ?? null,
        refunds: line.refundLines.map((r) => ({
          refundId: r.refund.id,
          quantity: r.quantity,
          subtotal: toNum(r.subtotal),
          tax: toNum(r.tax),
          restocked: r.restocked,
          restockType: r.restockType,
        })),
      };
    });
    const economics = resolveLineEconomics({
      orderId: order.id,
      currency,
      cancelledAt: order.cancelledAt,
      fulfillmentStatus: order.displayFulfillmentStatus,
      discountNet: order.discountNet,
      withoutTax: order.withoutTax,
      lines,
      refundsWithoutLines: order.refunds.filter((r) => r.lineItems.length === 0).map((r) => ({ refundId: r.id, amount: toNum(r.totalRefunded) })),
      refundedOnOrder: orderRefund(order),
    });

    // Return loss: only for orders that had a return, an inspection or a recorded cost.
    const inspection = inspections.get(order.id) ?? null;
    const entries = costs.get(order.id) ?? [];
    const returned = lines.filter((l) => l.refunds.length > 0);
    const returnedUnits = returned.reduce((s, l) => s + l.refunds.reduce((u, r) => u + r.quantity, 0), 0);
    const restockedUnits = returned.reduce((s, l) => s + l.refunds.filter((r) => r.restocked).reduce((u, r) => u + r.quantity, 0), 0);
    const returnedCost = returned.some((l) => l.unitCost === null) ? null : round(returned.reduce((s, l) => s + (l.unitCost ?? 0) * l.refunds.reduce((u, r) => u + r.quantity, 0), 0));
    const hasReturn = returnedUnits > 0 || inspection !== null || entries.length > 0;
    // The store's statement stands in for an inspection nobody made. It is applied here, never written on the order.
    const bySetting = byDefault && returnedUnits > 0 && inspection === null && entries.length === 0;
    const returnLoss = hasReturn
      ? resolveReturnLoss({
          unitCost: returnedCost,
          quantity: 1,
          currency,
          condition: (inspection?.condition ?? (bySetting ? 'RECOVERABLE' : 'UNINSPECTED')) as ReturnCondition,
          restocked: returnedUnits > 0 && restockedUnits === returnedUnits,
          packagingConfigured: null,
          costs: entries,
        })
      : null;
    return {
      orderId: order.id,
      name: order.name,
      orderDate: order.shopifyCreatedAt,
      currency,
      economics,
      returnLoss,
      returnedUnits,
      restockedUnits,
      ...(bySetting ? { bySetting: true as const } : {}),
      inspection: inspection ? { condition: inspection.condition, note: inspection.note, updatedAt: inspection.updatedAt } : null,
      costs: entries,
    };
  }

  async orderReturn(storeId: string, orderId: string) {
    const store = await this.store(storeId);
    const order = await this.repository.order(storeId, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const [result] = await this.assembled(storeId, store.currencyCode, [order]);
    return result!;
  }

  /**
   * The returned orders nobody checked yet, newest order first. The same orders make "Return loss" Unknown on the Money screen:
   * units came back, no inspection, no recorded cost, not cancelled, in the store currency. An inspection or a cost closes one.
   */
  async openReturns(storeId: string, query: OpenReturnsQuery) {
    const store = await this.store(storeId);
    const range = query.from && query.to ? dateWindow(query.from, query.to, store.ianaTimezone) : null;
    const window = range ? { from: range.instantFrom, to: range.instantTo } : null;
    const skip = (query.page - 1) * query.limit;
    const read = (from: number, take: number, fee?: 'OPEN_FEE' | 'NO_OPEN_FEE') => this.repository.openReturns(storeId, store.currencyCode, window, from, take, fee);
    const { backInStockUnlessLost } = await this.repository.setting(storeId);
    let rows: Awaited<ReturnType<typeof read>>['rows'];
    let counts: { unknown: number; bySetting: number };
    const states = new Map<string, 'NOT_CHECKED' | 'COURIER_FEE_NOT_KNOWN' | 'BY_SETTING'>();
    if (!backInStockUnlessLost) {
      const all = await read(skip, query.limit);
      rows = all.rows;
      counts = { unknown: all.total, bySetting: 0 };
      const feeOpen = await this.repository.unknownReturnFee(storeId, rows.map((row) => row.id));
      for (const row of rows) states.set(row.id, feeOpen.has(row.id) ? 'COURIER_FEE_NOT_KNOWN' : 'NOT_CHECKED');
    } else {
      // The orders that still need an answer come first; the ones that count by the setting stay listed, to be marked as lost.
      const open = await read(skip, query.limit, 'OPEN_FEE');
      const rest = await read(Math.max(0, skip - open.total), query.limit - open.rows.length, 'NO_OPEN_FEE');
      rows = [...open.rows, ...rest.rows];
      counts = { unknown: open.total, bySetting: rest.total };
      for (const row of open.rows) states.set(row.id, 'COURIER_FEE_NOT_KNOWN');
      for (const row of rest.rows) states.set(row.id, 'BY_SETTING');
    }
    const total = counts.unknown + counts.bySetting;
    const day = (at: Date) => storeDate(at, store.ianaTimezone);
    return {
      range: range ? { from: query.from!, to: query.to!, timezone: store.ianaTimezone } : null,
      total,
      /** `unknown` is above 0 exactly when returns keep Money's return line Unknown. */
      counts,
      page: query.page,
      limit: query.limit,
      hasMore: query.page * query.limit < total,
      orders: rows.map((order) => {
        const items = order.lineItems.map((line) => ({
          title: line.title,
          sku: line.sku,
          returnedUnits: line.refundLines.reduce((s, r) => s + r.quantity, 0),
          restockedUnits: line.refundLines.reduce((s, r) => s + (r.restocked ? r.quantity : 0), 0),
        }));
        const refundDays = order.refunds.flatMap((r) => (r.shopifyCreatedAt ? [r.shopifyCreatedAt.getTime()] : []));
        const refunded = order.refunds.map((r) => toNum(r.totalRefunded));
        return {
          orderId: order.id,
          state: states.get(order.id)!,
          name: order.name,
          orderDate: day(order.shopifyCreatedAt),
          /** The store day of the last refund. Null when Shopify gave no date. */
          lastRefundDate: refundDays.length > 0 ? day(new Date(Math.max(...refundDays))) : null,
          currency: order.currencyCode,
          /** Money given back on the order. Null when one refund has no amount. */
          refundedAmount: refunded.includes(null) ? null : round(refunded.reduce<number>((s, v) => s + (v ?? 0), 0)),
          returnedUnits: items.reduce((s, i) => s + i.returnedUnits, 0),
          restockedUnits: items.reduce((s, i) => s + i.restockedUnits, 0),
          items,
        };
      }),
    };
  }

  returnSetting(storeId: string) {
    return this.repository.setting(storeId);
  }

  async setReturnSetting(storeId: string, userId: string | null, backInStockUnlessLost: boolean) {
    await this.repository.saveSetting(storeId, userId, backInStockUnlessLost);
    return this.repository.setting(storeId);
  }

  /** The orders of `openReturns` that need an answer, the longest waiting first, for the profit and loss page (at most `limit`). */
  async oldestOpenReturns(storeId: string, range: { from: string; to: string }, limit: number) {
    const store = await this.store(storeId);
    const window = dateWindow(range.from, range.to, store.ianaTimezone);
    // Only the ones that still need an answer: with the setting on the others count as back in stock.
    const { backInStockUnlessLost } = await this.repository.setting(storeId);
    const { total, rows } = await this.repository.openReturns(storeId, store.currencyCode, { from: window.instantFrom, to: window.instantTo }, 0, limit, backInStockUnlessLost ? 'OPEN_FEE' : undefined, true);
    return {
      openTotal: total,
      open: rows.map((order) => ({
        orderId: order.id,
        orderName: order.name,
        returnedUnits: order.lineItems.reduce((sum, line) => sum + line.refundLines.reduce((s, r) => s + r.quantity, 0), 0),
        date: storeDate(order.shopifyCreatedAt, store.ianaTimezone),
      })),
    };
  }

  async setInspection(storeId: string, userId: string | null, orderId: string, input: InspectionInput) {
    if (!(await this.repository.orderBelongsToStore(storeId, orderId))) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    await this.repository.upsertInspection(storeId, orderId, userId, input.condition, input.note ?? null);
    return this.orderReturn(storeId, orderId);
  }

  /** A cost the merchant entered by hand. Needs a reference; replaying the same event id changes nothing. */
  async addCost(storeId: string, userId: string | null, orderId: string, input: ReturnCostInput) {
    const store = await this.store(storeId);
    const order = await this.repository.order(storeId, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    for (const [label, target] of [['reverses', input.reverses], ['corrects', input.corrects]] as const) {
      if (target && !(await this.repository.eventExists(storeId, orderId, target)))
        throw new AppError(`The event this ${label} is not on this order`, 404, 'RETURN_COST_EVENT_NOT_FOUND');
    }
    const eventId = input.eventId ?? `manual:${randomUUID()}`;
    const confirmedAt = input.confirmed ? (input.confirmedAt ?? this.now()) : null;
    const { row, created } = await this.repository.createCostOnce({
      storeId,
      orderId,
      eventId,
      component: input.component,
      amount: input.amount,
      currencyCode: input.currencyCode ?? order.currencyCode ?? store.currencyCode,
      source: 'MERCHANT_ENTERED',
      reference: input.reference,
      evidenced: true,
      confirmedAt,
      incurredAt: input.incurredAt ?? null,
      reversesEventId: input.reverses ?? null,
      correctsEventId: input.corrects ?? null,
      attachedTo: input.attachedTo ?? null,
      allocation: input.allocation ?? undefined,
      createdByUserId: userId,
    });
    if (!created && row.orderId !== orderId) throw new AppError('That event id belongs to another order', 409, 'RETURN_COST_EVENT_CONFLICT');
    return { created, ...(await this.orderReturn(storeId, orderId)) };
  }

  /** Called by the courier sync (project 08). Idempotent by event id. Not exposed over HTTP. */
  async recordCourierCharge(storeId: string, input: CourierReturnChargeInput) {
    if (!(await this.repository.orderBelongsToStore(storeId, input.orderId))) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const { row, created } = await this.repository.createCostOnce({
      storeId,
      orderId: input.orderId,
      eventId: input.eventId,
      component: input.component,
      amount: input.amount,
      currencyCode: input.currencyCode,
      source: 'BOSTA_CHARGE',
      reference: input.reference,
      evidenced: true,
      confirmedAt: input.confirmedAt ?? null,
      incurredAt: input.incurredAt ?? null,
      reversesEventId: input.reverses ?? null,
      correctsEventId: input.corrects ?? null,
      attachedTo: input.attachedTo ?? null,
      allocation: input.allocation ?? undefined,
    });
    if (!created && row.orderId !== input.orderId) throw new AppError('That event id belongs to another order', 409, 'RETURN_COST_EVENT_CONFLICT');
    return { created };
  }

  /** Net revenue and COGS per product, and return loss per order, over a date range. */
  async productSummary(storeId: string, range: { from?: string; to?: string; days: number }) {
    const store = await this.store(storeId);
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, store.ianaTimezone);

    const results: Awaited<ReturnType<ReturnsService['assembled']>> = [];
    // With a courier the money is that of the orders Money counts in the range; the units stay what was ordered (docs/COURIER_PROFIT.md).
    const courier = (await this.courierSales?.(storeId, from, to)) ?? null;
    const saleOf = new Map<string, 'COUNTED' | 'NOT_DELIVERED' | 'WAITING'>([
      ...(courier?.counted ?? []).map((id) => [id, 'COUNTED'] as const),
      ...(courier?.notDelivered ?? []).map((id) => [id, 'NOT_DELIVERED'] as const),
      ...(courier?.waiting ?? []).map((id) => [id, 'WAITING'] as const),
    ]);
    const rule = await this.repository.lineRule(storeId);
    const { backInStockUnlessLost } = await this.repository.setting(storeId);
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.orders(storeId, window.instantFrom, window.instantTo, PAGE, cursor, rule);
      if (page.length === 0) break;
      results.push(...(await this.assembled(storeId, store.currencyCode, page, backInStockUnlessLost)));
      cursor = page[page.length - 1]!.id;
      if (results.length >= MAX_ORDERS) {
        truncated = true;
        break;
      }
      if (page.length < PAGE) break;
    }

    // Orders placed before the range whose parcel closed in it: their money counts here, their units were ordered earlier.
    const seen = new Set(results.map((r) => r.orderId));
    const earlier = new Set([...saleOf.keys()].filter((id) => !seen.has(id)));
    if (!truncated)
      for (let i = 0, ids = [...earlier]; i < ids.length; i += PAGE) {
        const page = (await this.repository.ordersByIds(storeId, ids.slice(i, i + PAGE))).filter((order) => order.cancelledAt === null);
        results.push(...(await this.assembled(storeId, store.currencyCode, page, backInStockUnlessLost)));
      }

    type Row = {
      productId: string | null;
      title: string;
      unitsSold: number;
      unitsRefunded: number;
      unitsRestocked: number;
      revenueNet: number;
      revenueUnknownLines: number;
      taxNotReadLines: number;
      cogsNet: number;
      cogsUnknownLines: number;
      countedUnits: number;
      waitingUnits: number;
      notDeliveredUnits: number;
      currencies: Set<string>;
    };
    const products = new Map<string, Row>();
    let unallocatedRefunds = 0;
    const loss = { orders: 0, recognised: 0, pending: 0, incomplete: 0, unknown: 0, currencies: new Set<string>() };
    for (const r of results) {
      unallocatedRefunds += r.economics.unallocatedRefunds.length;
      const sale = courier ? saleOf.get(r.orderId) : 'COUNTED';
      const placed = !earlier.has(r.orderId);
      for (const l of r.economics.lines) {
        const key = l.productId ?? `line:${l.lineId}`;
        const row = products.get(key) ?? { productId: l.productId, title: l.title, unitsSold: 0, unitsRefunded: 0, unitsRestocked: 0, revenueNet: 0, revenueUnknownLines: 0, taxNotReadLines: 0, cogsNet: 0, cogsUnknownLines: 0, countedUnits: 0, waitingUnits: 0, notDeliveredUnits: 0, currencies: new Set<string>() };
        row.currencies.add(r.currency);
        if (placed) {
          row.unitsSold += l.units.sold;
          row.unitsRefunded += l.units.refunded;
          row.unitsRestocked += l.units.restocked + l.units.courierReturned;
        }
        if (sale === 'WAITING') row.waitingUnits += l.units.sold;
        else if (sale === 'NOT_DELIVERED') row.notDeliveredUnits += l.units.sold;
        else if (sale === 'COUNTED') row.countedUnits += l.units.sold;
        products.set(key, row);
        if (sale !== 'COUNTED') continue;
        if (l.revenue.status === 'KNOWN') row.revenueNet = round(row.revenueNet + (l.revenue.net ?? 0));
        else {
          row.revenueUnknownLines += 1;
          if (l.revenue.reason === 'TAX_NOT_READ') row.taxNotReadLines += 1;
        }
        if (l.cogs.status === 'KNOWN') row.cogsNet = round(row.cogsNet + (l.cogs.net ?? 0));
        else row.cogsUnknownLines += 1;
      }
      if (placed && r.returnLoss) {
        loss.orders += 1;
        loss.currencies.add(r.currency);
        loss.recognised = round(loss.recognised + r.returnLoss.returnLoss.recognisedTotal);
        loss.pending = round(loss.pending + r.returnLoss.returnLoss.pendingTotal);
        if (r.returnLoss.returnLoss.status === 'INCOMPLETE') loss.incomplete += 1;
        if (r.returnLoss.returnLoss.status === 'UNKNOWN') loss.unknown += 1;
      }
    }
    const rows = [...products.values()].map((p) => ({
      productId: p.productId,
      title: p.title,
      unitsSold: p.unitsSold,
      unitsRefunded: p.unitsRefunded,
      unitsRestocked: p.unitsRestocked,
      ...(courier ? { delivery: { countedUnits: p.countedUnits, waitingUnits: p.waitingUnits, notDeliveredUnits: p.notDeliveredUnits } } : {}),
      netRevenue: p.revenueUnknownLines === 0 ? p.revenueNet : null,
      netRevenueKnownSubtotal: p.revenueNet,
      revenueStatus: p.revenueUnknownLines === 0 ? ('KNOWN' as const) : ('INCOMPLETE' as const),
      unknownRevenueLines: p.revenueUnknownLines,
      netCogs: p.cogsUnknownLines === 0 ? p.cogsNet : null,
      netCogsKnownSubtotal: p.cogsNet,
      cogsStatus: p.cogsUnknownLines === 0 ? ('KNOWN' as const) : ('INCOMPLETE' as const),
      // The order currency when every line was in one currency; null when mixed (then the amounts above are not added).
      currency: p.currencies.size === 1 ? ([...p.currencies][0] ?? null) : null,
      mixedCurrencies: p.currencies.size > 1,
      // Worked out live from the orders, so an amount here is never "being recalculated".
      unknownReasons: {
        ...(p.revenueUnknownLines > 0 ? { netRevenue: p.taxNotReadLines > 0 ? ('TAX_NOT_READ' as const) : ('UNREADABLE_LINES' as const) } : {}),
        ...(p.cogsUnknownLines > 0 ? { netCogs: 'MISSING_COST' as const } : {}),
      },
    }));
    rows.sort((a, b) => b.netRevenueKnownSubtotal - a.netRevenueKnownSubtotal);
    const all = [...products.values()];
    const currencies = new Set(all.flatMap((p) => [...p.currencies]));
    const mixed = currencies.size > 1;
    const sum = (pick: (p: Row) => number) => round(all.reduce((total, p) => total + pick(p), 0));
    const unknownRevenueLines = sum((p) => p.revenueUnknownLines);
    const unknownCostLines = sum((p) => p.cogsUnknownLines);
    const netRevenue = sum((p) => p.revenueNet);
    const netCogs = sum((p) => p.cogsNet);
    return {
      range: { from, to, timezone: store.ianaTimezone },
      /** Only with a courier: the money is that of delivered orders, and each product has `delivery`. */
      ...(courier ? { revenueBasis: 'DELIVERED' as const } : {}),
      basis: rule.withoutTax ? ('DISCOUNTED_TOTAL_WITHOUT_TAX' as const) : ('DISCOUNTED_TOTAL_EX_TAX' as const),
      /** Every product of the range together. Amounts in different currencies are never added: then they are null. */
      totals: {
        netRevenue: mixed || unknownRevenueLines > 0 ? null : netRevenue,
        netRevenueKnownSubtotal: mixed ? null : netRevenue,
        unknownRevenueLines,
        netCogs: mixed || unknownCostLines > 0 ? null : netCogs,
        netCogsKnownSubtotal: mixed ? null : netCogs,
        unknownCostLines,
        currency: currencies.size === 1 ? [...currencies][0]! : null,
        mixedCurrencies: mixed,
      },
      orders: results.length,
      products: rows,
      returnLoss: {
        orders: loss.orders,
        recognisedTotal: loss.currencies.size > 1 ? null : loss.recognised,
        pendingTotal: loss.currencies.size > 1 ? null : loss.pending,
        ordersIncomplete: loss.incomplete,
        ordersNotInspected: loss.unknown,
        currency: loss.currencies.size === 1 ? ([...loss.currencies][0] ?? null) : null,
        converted: false as const,
      },
      unallocatedRefunds,
      truncated,
    };
  }
}

export const returnsService = new ReturnsService();
