import { countedOrderWhere, type OrderTrips } from '../../lib/closed-parcels.js';
import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { CourierFeeRepository } from './courier-fee.repository.js';
import { isCodGateway, resolveCourierCodFee, type CourierFeeShipment } from './courier-fee-resolver.js';
import { PaymentFeeRepository, type PaymentFeeOrderRow } from './payment-fee.repository.js';
import { actualFeeRecordSchema, orderGatewaysSchema, type ActualFeeRecord, type FeeRuleInput } from './payment-fee.schema.js';
import {
  gatewayKeyOf,
  gatewayProviderOf,
  resolveOrderPaymentFees,
  ruleAt,
  summarisePaymentFees,
  SHOPIFY_PAYMENTS_KEY,
  type FeeRuleRow,
  type GatewayFeeRow,
  type ResolvedPaymentFees,
} from './payment-fee-resolver.js';

const PAGE = 500;
const MAX_ORDERS = 50_000;
/** The Shopify access scope for payouts and balance transactions (the owner approved requesting it on 2026-12-04). */
export const SHOPIFY_PAYMENTS_SCOPE = 'read_shopify_payments_payouts';

export class PaymentFeeService {
  constructor(
    private readonly repository: PaymentFeeRepository = new PaymentFeeRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly courierFees: Pick<CourierFeeRepository, 'shipmentsByOrder'> = new CourierFeeRepository(),
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  // --- merchant rules ---------------------------------------------------------------------------------------------

  /** The latest version of each gateway's rule. */
  async listRules(storeId: string) {
    const all = await this.repository.rules(storeId);
    const heads = new Map<string, (typeof all)[number]>();
    for (const rule of all) heads.set(rule.gatewayKey, rule);
    return [...heads.values()];
  }

  async ruleHistory(storeId: string, gatewayKey: string) {
    const history = await this.repository.ruleHistory(storeId, gatewayKey);
    if (history.length === 0) throw new AppError('Fee rule not found', 404, 'FEE_RULE_NOT_FOUND');
    return history;
  }

  /**
   * Sets the percent and fixed fee for a gateway from `effectiveFrom` (default now). The previous version stops at that
   * moment, so orders placed earlier keep the fee rule they had.
   */
  async setRule(storeId: string, userId: string | null, input: FeeRuleInput) {
    const store = await this.store(storeId);
    const gatewayKey = gatewayKeyOf(input.gatewayName);
    if (!gatewayKey) throw new AppError('Give the gateway a name', 400, 'FEE_RULE_BAD_GATEWAY');
    const effectiveFrom = input.effectiveFrom ?? this.now();
    const history = await this.repository.ruleHistory(storeId, gatewayKey);
    const latest = history[history.length - 1];
    if (latest && effectiveFrom.getTime() <= latest.effectiveFrom.getTime())
      throw new AppError('A new fee rule must start after the current one started', 409, 'FEE_RULE_VERSION_ORDER');
    const close = latest && (latest.effectiveUntil === null || latest.effectiveUntil.getTime() > effectiveFrom.getTime()) ? latest.id : null;
    return this.repository.appendRule(
      storeId,
      {
        gatewayKey,
        displayName: input.gatewayName,
        percent: input.percent,
        fixedAmount: input.fixedAmount,
        currencyCode: input.currencyCode ?? store.currencyCode,
        effectiveFrom,
        createdByUserId: userId,
        version: (latest?.version ?? 0) + 1,
      },
      close,
    );
  }

  async endRule(storeId: string, gatewayKey: string, effectiveUntil?: Date) {
    const history = await this.ruleHistory(storeId, gatewayKey);
    const head = history[history.length - 1]!;
    const until = effectiveUntil ?? this.now();
    if (until.getTime() <= head.effectiveFrom.getTime()) throw new AppError('The end must be after the start', 400, 'FEE_RULE_BAD_RANGE');
    if (head.effectiveUntil && head.effectiveUntil.getTime() <= until.getTime()) throw new AppError('That rule has already ended', 409, 'FEE_RULE_ALREADY_ENDED');
    return this.repository.endRule(head.id, until);
  }

  // --- ingestion: called by a Shopify sync, not by an HTTP route ---------------------------------------------------

  /** Replaces the gateways recorded for an order. Names are normalised; the same gateway twice counts once. */
  async recordOrderGateways(storeId: string, orderId: string, gateways: unknown) {
    const parsed = orderGatewaysSchema.parse(gateways);
    if (!(await this.repository.orderBelongsToStore(storeId, orderId))) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const byKey = new Map<string, { gatewayKey: string; gatewayName: string; amount: number | null }>();
    for (const g of parsed) {
      const key = gatewayKeyOf(g.gatewayName);
      if (!key) continue;
      const existing = byKey.get(key);
      if (existing) existing.amount = existing.amount === null || g.amount == null ? (existing.amount ?? g.amount ?? null) : existing.amount + g.amount;
      else byKey.set(key, { gatewayKey: key, gatewayName: g.gatewayName, amount: g.amount ?? null });
    }
    await this.repository.replaceOrderGateways(storeId, orderId, [...byKey.values()]);
  }

  /** Records Shopify Payments fees exactly as reported (a refunded fee is a negative amount). Idempotent per source id. */
  async recordActualFees(storeId: string, records: ActualFeeRecord[]) {
    for (const record of records) {
      const parsed = actualFeeRecordSchema.parse(record);
      if (!(await this.repository.orderBelongsToStore(storeId, parsed.orderId))) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
      await this.repository.upsertActualFee(storeId, parsed);
    }
  }

  // --- resolving --------------------------------------------------------------------------------------------------

  /** The courier's shipments, read only for the orders paid by a cash-on-delivery gateway. */
  private async courierShipments(storeId: string, orders: PaymentFeeOrderRow[]): Promise<Map<string, CourierFeeShipment[]>> {
    const cod = orders.filter((o) => o.paymentGateways.some((g) => isCodGateway(g.gatewayKey))).map((o) => o.id);
    return this.courierFees.shipmentsByOrder(storeId, cod);
  }

  /** Paymob and Kashier fees, read only for the orders Shopify says were paid through one of them. */
  private async gatewayFees(storeId: string, orders: PaymentFeeOrderRow[]): Promise<Map<string, GatewayFeeRow[]>> {
    const paid = orders.filter((o) => o.paymentGateways.some((g) => gatewayProviderOf(g.gatewayKey) !== null)).map((o) => o.id);
    return this.repository.gatewayFeesByOrder(storeId, paid);
  }

  private resolveRow(order: PaymentFeeOrderRow, rules: FeeRuleRow[], fallbackCurrency: string, shipments?: CourierFeeShipment[], gatewayFees?: GatewayFeeRow[]): ResolvedPaymentFees {
    const currencyCode = order.currencyCode ?? fallbackCurrency;
    const refunded = order.refunds.reduce((sum, r) => sum + (r.totalRefunded === null ? 0 : Number(r.totalRefunded.toString())), 0);
    return resolveOrderPaymentFees(
      {
        orderId: order.id,
        createdAt: order.shopifyCreatedAt,
        currencyCode: order.currencyCode ?? fallbackCurrency,
        chargedTotal: order.currentTotalAmount === null ? null : Number(order.currentTotalAmount.toString()) + refunded,
        gateways: order.paymentGateways.map((g) => ({ gatewayKey: g.gatewayKey, gatewayName: g.gatewayName, amount: g.amount === null ? null : Number(g.amount.toString()) })),
        actualFees: order.paymentFeesActual.map((f) => ({ sourceId: f.sourceId, feeAmount: Number(f.feeAmount.toString()), currencyCode: f.currencyCode, occurredAt: f.occurredAt })),
        courierCodFee: shipments && shipments.length > 0 ? resolveCourierCodFee(currencyCode, shipments) : null,
        gatewayFees,
      },
      rules,
    );
  }

  async orderFees(storeId: string, orderId: string) {
    const store = await this.store(storeId);
    const order = await this.repository.order(storeId, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const [shipments, gatewayFees] = await Promise.all([this.courierShipments(storeId, [order]), this.gatewayFees(storeId, [order])]);
    return this.resolveRow(order, await this.repository.rules(storeId), store.currencyCode, shipments.get(order.id), gatewayFees.get(order.id));
  }

  /** Every order's resolved fees in a window, dated in the store timezone. Feeds the Money in & out statement. */
  async rangeRows(storeId: string, from: string, to: string, trips?: OrderTrips) {
    const store = await this.store(storeId);
    const window = dateWindow(from, to, store.ianaTimezone);
    const rules = await this.repository.rules(storeId);
    const rows: Array<ResolvedPaymentFees & { orderDate: string; orderCurrency: string }> = [];
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.orders(storeId, window.instantFrom, window.instantTo, PAGE, cursor, countedOrderWhere(storeId, trips, store.ianaTimezone));
      if (page.length === 0) break;
      const [shipments, gatewayFees] = await Promise.all([this.courierShipments(storeId, page), this.gatewayFees(storeId, page)]);
      for (const order of page)
        rows.push({ ...this.resolveRow(order, rules, store.currencyCode, shipments.get(order.id), gatewayFees.get(order.id)), orderDate: storeDate(order.shopifyCreatedAt, store.ianaTimezone), orderCurrency: order.currencyCode ?? store.currencyCode });
      cursor = page[page.length - 1]!.id;
      if (rows.length >= MAX_ORDERS) {
        truncated = true;
        break;
      }
      if (page.length < PAGE) break;
    }
    return { rows, truncated };
  }

  /** Fees for a period, split Actual and Estimated, with Data quality items for what is Unknown or estimated by fallback. */
  async summary(storeId: string, range: { from?: string; to?: string; days: number }) {
    const store = await this.store(storeId);
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, store.ianaTimezone);
    const rules = await this.repository.rules(storeId);

    const resolved: ResolvedPaymentFees[] = [];
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.orders(storeId, window.instantFrom, window.instantTo, PAGE, cursor);
      if (page.length === 0) break;
      const [shipments, gatewayFees] = await Promise.all([this.courierShipments(storeId, page), this.gatewayFees(storeId, page)]);
      for (const order of page) resolved.push(this.resolveRow(order, rules, store.currencyCode, shipments.get(order.id), gatewayFees.get(order.id)));
      cursor = page[page.length - 1]!.id;
      if (resolved.length >= MAX_ORDERS) {
        truncated = true;
        break;
      }
      if (page.length < PAGE) break;
    }
    const totals = summarisePaymentFees(resolved);
    const shopifyPaymentsActualAccess = store.shopifyConnection?.scopes.includes(SHOPIFY_PAYMENTS_SCOPE) ?? false;
    const dataQuality: Array<{ code: string; orders: number; gatewayKey?: string; gatewayName?: string; message: string }> = [];
    for (const u of totals.unknownByGateway) {
      dataQuality.push({
        code: u.reason === 'NO_RULE' ? 'GATEWAY_WITHOUT_FEE_RULE' : `FEE_${u.reason}`,
        orders: u.orders,
        gatewayKey: u.gatewayKey,
        gatewayName: u.gatewayName,
        message:
          u.reason === 'NO_RULE'
            ? `Orders paid with ${u.gatewayName} have no fee rule, so their payment fees are Unknown, not zero. Add a rule for this gateway.`
            : `Payment fees for ${u.gatewayName} could not be worked out (${u.reason}).`,
      });
    }
    if (totals.fallbackOrders > 0)
      dataQuality.push({
        code: 'SHOPIFY_PAYMENTS_FEES_ESTIMATED',
        orders: totals.fallbackOrders,
        gatewayKey: SHOPIFY_PAYMENTS_KEY,
        message: shopifyPaymentsActualAccess
          ? 'Actual Shopify Payments fees have not synced for these orders yet, so a merchant rule stands in as an estimate.'
          : 'Approve Shopify payouts access so Metrico can read the actual Shopify Payments fees. Until then these orders use your estimated rule.',
      });
    if (totals.noGatewayData > 0)
      dataQuality.push({ code: 'ORDER_GATEWAY_UNKNOWN', orders: totals.noGatewayData, message: 'These orders have no payment gateway recorded, so their fees are Unknown.' });
    return { range: { from, to, timezone: store.ianaTimezone }, currencyCode: store.currencyCode, shopifyPaymentsActualAccess, ...totals, dataQuality, truncated };
  }

  /** Gateways seen on orders in a period and whether each has a fee rule today. Drives the rules setup screen. */
  async gateways(storeId: string, range: { from?: string; to?: string; days: number }) {
    const store = await this.store(storeId);
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, store.ianaTimezone);
    const [counts, rules] = await Promise.all([this.repository.gatewayCounts(storeId, window.instantFrom, window.instantTo), this.repository.rules(storeId)]);
    return {
      range: { from, to },
      gateways: counts
        .map((c) => ({ ...c, hasRule: ruleAt(rules, c.gatewayKey, this.now()) !== null, actualFeesApply: c.gatewayKey === SHOPIFY_PAYMENTS_KEY }))
        .sort((a, b) => b.orders - a.orders),
    };
  }
}

export const paymentFeeService = new PaymentFeeService();
