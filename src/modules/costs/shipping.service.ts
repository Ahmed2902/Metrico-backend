import { countedOrderWhere, type OrderTrips } from '../../lib/closed-parcels.js';
import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { EGYPT_GOVERNORATES } from '../regions/index.js';
import { CourierFeeRepository } from './courier-fee.repository.js';
import type { CourierFeeShipment } from './courier-fee-resolver.js';
import { resolveOrderShipping, shippingSourceAt, summariseShipping, DEFAULT_SHIPPING_SOURCE, type ResolvedShipping, type ShippingSettingRow } from './shipping-resolver.js';
import { chargedOf, ShippingCostRepository, type ShippingOrderRow } from './shipping.repository.js';
import type { ShippingSettingInput } from './shipping.schema.js';

const PAGE = 500;
const MAX_ORDERS = 50_000;
const REGION_NAMES = new Map(EGYPT_GOVERNORATES.map((g) => [`EG-${g.code}`, g.name]));

export class ShippingCostService {
  constructor(
    private readonly repository: ShippingCostRepository = new ShippingCostRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly courierFees: Pick<CourierFeeRepository, 'shipmentsByOrder'> = new CourierFeeRepository(),
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeCurrency(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  /** The source in force now, the history, and what the merchant may pick. `confirmed` is false until a source is saved. */
  async getSetting(storeId: string) {
    await this.store(storeId);
    const [settings, courierAvailable, courierSince] = await Promise.all([this.repository.settings(storeId), this.repository.hasActiveCourier(storeId), this.repository.courierFeesSince(storeId)]);
    const { source, setting: current } = shippingSourceAt(settings, this.now(), courierSince);
    return {
      confirmed: settings.length > 0,
      /** With a courier connected its own fees are the cost, and nothing has to be chosen. */
      needsSetup: settings.length === 0 && source !== 'COURIER',
      current: current ?? { source, isDefault: true },
      available: {
        SHOPIFY_SHIPPING_CHARGE: true,
        MERCHANT_RULE: true,
        COURIER: courierAvailable,
      },
      recommended: courierAvailable ? 'COURIER' : DEFAULT_SHIPPING_SOURCE,
      history: [...settings].reverse(),
    };
  }

  /**
   * Chooses the shipping cost source from `effectiveFrom` (default now). The setting before it is closed at that moment,
   * not edited, so orders placed earlier keep the source they had. COURIER needs an active courier connection.
   */
  async setSetting(storeId: string, userId: string | null, input: ShippingSettingInput) {
    const store = await this.store(storeId);
    if (input.source === 'COURIER' && !(await this.repository.hasActiveCourier(storeId)))
      throw new AppError('Connect a courier before choosing courier fees as the shipping cost', 422, 'SHIPPING_COURIER_NOT_CONNECTED');
    for (const rate of input.rates ?? [])
      if (!REGION_NAMES.has(rate.regionKey)) throw new AppError(`Unknown region ${rate.regionKey}`, 400, 'SHIPPING_UNKNOWN_REGION');

    const effectiveFrom = input.effectiveFrom ?? this.now();
    const settings = await this.repository.settings(storeId);
    const latest = settings[settings.length - 1];
    if (latest && effectiveFrom.getTime() <= latest.effectiveFrom.getTime())
      throw new AppError('A new shipping source must start after the current one started', 409, 'SHIPPING_VERSION_ORDER');
    const close = latest && (latest.effectiveUntil === null || latest.effectiveUntil.getTime() > effectiveFrom.getTime()) ? latest.id : null;
    const isRule = input.source === 'MERCHANT_RULE';
    return this.repository.append(
      storeId,
      {
        source: input.source,
        defaultAmount: isRule ? input.defaultAmount! : null,
        currencyCode: isRule ? (input.currencyCode ?? store.currencyCode) : null,
        effectiveFrom,
        createdByUserId: userId,
        rates: isRule ? (input.rates ?? []) : [],
      },
      close,
    );
  }

  private resolveRow(order: ShippingOrderRow, settings: ShippingSettingRow[], courierSince: Date | null, fallbackCurrency: string, shipments?: CourierFeeShipment[]): ResolvedShipping {
    const key = order.region?.regionKey ?? null;
    return resolveOrderShipping(
      {
        orderId: order.id,
        createdAt: order.shopifyCreatedAt,
        currencyCode: order.currencyCode ?? fallbackCurrency,
        charged: chargedOf(order),
        regionKey: key,
        regionName: key ? (REGION_NAMES.get(key) ?? null) : null,
        ...(shipments ? { courierShipments: shipments } : {}),
      },
      settings,
      courierSince,
    );
  }

  async orderShipping(storeId: string, orderId: string) {
    const store = await this.store(storeId);
    const order = await this.repository.order(storeId, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    const [settings, courierSince] = await Promise.all([this.repository.settings(storeId), this.repository.courierFeesSince(storeId)]);
    const shipments = shippingSourceAt(settings, order.shopifyCreatedAt, courierSince).source === 'COURIER' ? ((await this.courierFees.shipmentsByOrder(storeId, [order.id])).get(order.id) ?? []) : undefined;
    return this.resolveRow(order, settings, courierSince, store.currencyCode, shipments);
  }

  /** Every order's resolved shipping in a window, dated in the store timezone. Feeds the Money in & out statement. */
  async rangeRows(storeId: string, from: string, to: string, trips?: OrderTrips) {
    const store = await this.store(storeId);
    const window = dateWindow(from, to, store.ianaTimezone);
    const [settings, rule, courierSince] = await Promise.all([this.repository.settings(storeId), this.repository.lineRule(storeId), this.repository.courierFeesSince(storeId)]);
    const rows: Array<ResolvedShipping & { orderDate: string; orderCurrency: string }> = [];
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.orders(storeId, window.instantFrom, window.instantTo, PAGE, cursor, rule, countedOrderWhere(storeId, trips, store.ianaTimezone));
      if (page.length === 0) break;
      // A store on courier fees reads the shipments behind each order. Without them every such order would be Unknown, as it was before this was found on the courier demo.
      const needsCourier = page.some((o) => shippingSourceAt(settings, o.shopifyCreatedAt, courierSince).source === 'COURIER');
      const shipments = needsCourier ? await this.courierFees.shipmentsByOrder(storeId, page.map((o) => o.id)) : null;
      for (const order of page)
        rows.push({
          ...this.resolveRow(order, settings, courierSince, store.currencyCode, shipments?.get(order.id) ?? (shipments ? [] : undefined)),
          orderDate: storeDate(order.shopifyCreatedAt, store.ianaTimezone),
          orderCurrency: order.currencyCode ?? store.currencyCode,
        });
      cursor = page[page.length - 1]!.id;
      if (rows.length >= MAX_ORDERS) {
        truncated = true;
        break;
      }
      if (page.length < PAGE) break;
    }
    return { rows, truncated, courierConnected: await this.repository.hasActiveCourier(storeId) };
  }

  /** Shipping charged, cost and profit/loss for the orders in a period, with a count of orders whose cost is unknown. */
  async summary(storeId: string, range: { from?: string; to?: string; days: number }) {
    const store = await this.store(storeId);
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = range.from ?? addDateDays(today, -(range.days - 1));
    const to = range.to ?? today;
    const window = dateWindow(from, to, store.ianaTimezone);
    const [settings, rule, courierSince] = await Promise.all([this.repository.settings(storeId), this.repository.lineRule(storeId), this.repository.courierFeesSince(storeId)]);

    const resolved: ResolvedShipping[] = [];
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.orders(storeId, window.instantFrom, window.instantTo, PAGE, cursor, rule);
      if (page.length === 0) break;
      // The courier's shipments are read only when some order's source is COURIER (the store switched to it in this period).
      const needsCourier = page.some((o) => shippingSourceAt(settings, o.shopifyCreatedAt, courierSince).source === 'COURIER');
      const shipments = needsCourier ? await this.courierFees.shipmentsByOrder(storeId, page.map((o) => o.id)) : null;
      for (const order of page) resolved.push(this.resolveRow(order, settings, courierSince, store.currencyCode, shipments?.get(order.id) ?? (shipments ? [] : undefined)));
      cursor = page[page.length - 1]!.id;
      if (resolved.length >= MAX_ORDERS) {
        truncated = true;
        break;
      }
      if (page.length < PAGE) break;
    }
    const totals = summariseShipping(resolved);
    const dataQuality: Array<{ code: string; orders: number; message: string }> = [];
    const missing = totals.unknownByReason;
    if (missing.NO_LINKED_SHIPMENT) dataQuality.push({ code: 'COURIER_SHIPMENT_NOT_LINKED', orders: missing.NO_LINKED_SHIPMENT, message: 'These orders have no courier shipment linked, so their courier shipping cost is Unknown, not zero. Link them in Orders.' });
    if (missing.COURIER_FEE_MISSING) dataQuality.push({ code: 'COURIER_FEE_MISSING', orders: missing.COURIER_FEE_MISSING, message: 'The courier has not reported a fee for these orders’ shipments, so their shipping cost is Unknown, not zero.' });
    if (missing.CURRENCY_UNKNOWN) dataQuality.push({ code: 'COURIER_FEE_CURRENCY_UNKNOWN', orders: missing.CURRENCY_UNKNOWN, message: 'The courier did not say which currency its fee is in, so the cost is Unknown rather than assumed.' });
    return { range: { from, to, timezone: store.ianaTimezone }, currencyCode: store.currencyCode, ...totals, dataQuality, truncated };
  }
}

export const shippingCostService = new ShippingCostService();
