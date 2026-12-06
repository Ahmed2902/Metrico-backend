import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { EGYPT_GOVERNORATES } from '../regions/index.js';
import { resolveOrderShipping, settingAt, summariseShipping, DEFAULT_SHIPPING_SOURCE, type ResolvedShipping, type ShippingSettingRow } from './shipping-resolver.js';
import { chargedOf, ShippingCostRepository, type ShippingOrderRow } from './shipping.repository.js';
import type { ShippingSettingInput } from './shipping.schema.js';

const PAGE = 500;
const MAX_ORDERS = 50_000;
const REGION_NAMES = new Map(EGYPT_GOVERNORATES.map((g) => [`EG-${g.code}`, g.name]));

export class ShippingCostService {
  constructor(
    private readonly repository: ShippingCostRepository = new ShippingCostRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeCurrency(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  /** The source in force now, the history, and what the merchant may pick. `confirmed` is false until a source is saved. */
  async getSetting(storeId: string) {
    await this.store(storeId);
    const [settings, courierAvailable] = await Promise.all([this.repository.settings(storeId), this.repository.hasActiveCourier(storeId)]);
    const current = settingAt(settings, this.now());
    return {
      confirmed: settings.length > 0,
      needsSetup: settings.length === 0,
      current: current ?? { source: DEFAULT_SHIPPING_SOURCE, isDefault: true },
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

  private resolveRow(order: ShippingOrderRow, settings: ShippingSettingRow[], fallbackCurrency: string): ResolvedShipping {
    const key = order.region?.regionKey ?? null;
    return resolveOrderShipping(
      {
        orderId: order.id,
        createdAt: order.shopifyCreatedAt,
        currencyCode: order.currencyCode ?? fallbackCurrency,
        charged: chargedOf(order),
        regionKey: key,
        regionName: key ? (REGION_NAMES.get(key) ?? null) : null,
      },
      settings,
    );
  }

  async orderShipping(storeId: string, orderId: string) {
    const store = await this.store(storeId);
    const order = await this.repository.order(storeId, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
    return this.resolveRow(order, await this.repository.settings(storeId), store.currencyCode);
  }

  /** Every order's resolved shipping in a window, dated in the store timezone. Feeds the Money in & out statement. */
  async rangeRows(storeId: string, from: string, to: string) {
    const store = await this.store(storeId);
    const window = dateWindow(from, to, store.ianaTimezone);
    const settings = await this.repository.settings(storeId);
    const rows: Array<ResolvedShipping & { orderDate: string; orderCurrency: string }> = [];
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.orders(storeId, window.instantFrom, window.instantTo, PAGE, cursor);
      if (page.length === 0) break;
      for (const order of page)
        rows.push({ ...this.resolveRow(order, settings, store.currencyCode), orderDate: storeDate(order.shopifyCreatedAt, store.ianaTimezone), orderCurrency: order.currencyCode ?? store.currencyCode });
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
    const settings = await this.repository.settings(storeId);

    const resolved: ResolvedShipping[] = [];
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const page = await this.repository.orders(storeId, window.instantFrom, window.instantTo, PAGE, cursor);
      if (page.length === 0) break;
      for (const order of page) resolved.push(this.resolveRow(order, settings, store.currencyCode));
      cursor = page[page.length - 1]!.id;
      if (resolved.length >= MAX_ORDERS) {
        truncated = true;
        break;
      }
      if (page.length < PAGE) break;
    }
    return { range: { from, to, timezone: store.ianaTimezone }, currencyCode: store.currencyCode, ...summariseShipping(resolved), truncated };
  }
}

export const shippingCostService = new ShippingCostService();
