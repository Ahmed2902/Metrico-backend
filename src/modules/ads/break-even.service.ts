import { isDemoData } from '../../lib/data-mode.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import {
  adCostFactor,
  moneyQuerySchema,
  moneyService,
  productContribution,
  rollUpBreakEven,
  taxNotReadIn,
  variableCostRatio,
  withAdCost,
  type BreakEven,
  type MoneyService,
  type ProductContribution,
  type ProductEconomics,
} from '../business-performance/index.js';
import { adChannelOfAcquisition, type AdsProvider } from './ads-labels.js';
import type { LineRule } from '../feature-flags/index.js';
import { AdsRepository } from './ads.repository.js';
import { BreakEvenRepository, REASON_ORDER, type AttributedResultRow, type BreakEvenEntityKind, type EntityAdLinkRow } from './break-even.repository.js';

/** The costs behind a product margin are read over this window: long enough to be steady, short enough to follow price and cost changes. */
export const BREAK_EVEN_ECONOMICS_DAYS = 90;
const CACHE_MS = 60_000;
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

export interface BreakEvenEntityInput {
  id: string;
  providerEntityId: string;
  provider: AdsProvider;
  currency: string | null;
  /** The entity's spend in the window, in `currency`. */
  spend: number | null;
  /** The same in the account's own currency, when `spend` was converted: its ads are read in that one. */
  accountSpend?: number | null;
  providerRoas: number | null;
}

/** What Metrico's own pixel credits to this entity, next to what the platform reports. A different basis, said so. */
export interface AttributedTrust {
  /** UNKNOWN when the pixel credited no order to any paid ad in the window, so an entity's zero cannot be told from "no evidence". */
  state: 'KNOWN' | 'PARTIAL' | 'UNKNOWN';
  orders: number | null;
  /** Product net revenue of the credited orders ÷ spend. The basis break-even is on. */
  roas: number | null;
  /** Order totals ÷ spend. The basis ad platforms report on (includes tax and shipping). */
  orderValueRoas: number | null;
  providerRoas: number | null;
  /** Credited orders the courier brought back (refused, or returned after delivery). They are not counted in `orders` or `roas` (AHM-266). */
  returnedOrders?: number;
  /** Share of `orders` whose parcel is still moving, so their outcome is not final yet. Null without orders. */
  stillMovingShare?: number | null;
  /** Provider ROAS ÷ Metrico order-value ROAS − 1. Positive means the platform reports more than Metrico can credit. */
  roasGap: number | null;
  /** Why `roas` is null when the credited orders are known but their revenue is not (docs/ORDER_DISCOUNTS.md). */
  unknownReason?: 'RECALCULATING' | 'TAX_NOT_READ' | 'UNREADABLE_LINES' | null;
  note: string;
}

export interface EntityBreakEven {
  breakEven: BreakEven;
  attributed: AttributedTrust;
  /** Metrico ROAS ÷ break-even ROAS − 1. Negative means the entity loses money before fixed costs. Null when either is unknown. */
  roasVsBreakEven: number | null;
}

/** Where one campaign's spend in a window went, by the product each ad is confidently mapped to (AHM-258). */
export interface CampaignProductSpend {
  campaignId: string;
  /** Spend of every ad under the campaign in the window, in the ad account's currency. */
  totalSpend: number;
  /** Spend of ads with no confident product mapping. */
  unmappedSpend: number;
  /** Mapped spend per product. An ad that sells several products shares its spend evenly between them. */
  products: Array<{ productId: string; spend: number }>;
}

interface StoreInputs {
  currency: string;
  variable: ReturnType<typeof variableCostRatio>;
  products: Map<string, ProductContribution>;
  /** Stored rows wait to be rebuilt after a switch of the line rule: every product's break-even is unknown. */
  recalculating: boolean;
  adCost: number;
}

/**
 * Break-even for ad entities (AHM-249): the margin of the products an ad sells, worked from the merchant's real costs,
 * and what Metrico can credit to the ad itself. Advice only; nothing here acts on an ad platform.
 */
export class BreakEvenService {
  private readonly cache = new Map<string, { at: number; rule: LineRule; revision: string; value: Promise<StoreInputs> }>();

  constructor(
    private readonly repository: BreakEvenRepository = new BreakEvenRepository(),
    private readonly stores: Pick<AdsRepository, 'storeSettings'> = new AdsRepository(),
    private readonly money: Pick<MoneyService, 'read'> = moneyService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Store-wide inputs, shared by every entity of a request and kept for a minute. */
  private async storeInputs(storeId: string): Promise<StoreInputs> {
    // A demo store reads its own throwaway database, and the same store id can be shown with different data (the courier and
    // no-courier scenarios), so its inputs are never kept.
    const [rule, revision] = await Promise.all([this.repository.lineRule(storeId), this.repository.returnSettingStamp(storeId)]);
    if (isDemoData()) return this.loadStoreInputs(storeId, rule);
    const cached = this.cache.get(storeId);
    const at = this.now().getTime();
    // Never the inputs of the other line rule after a switch, and never a "being recalculated" answer once it is done.
    if (cached && cached.rule.discountNet === rule.discountNet && cached.rule.withoutTax === rule.withoutTax && cached.revision === revision && at - cached.at < CACHE_MS) return cached.value;
    const value = this.loadStoreInputs(storeId, rule);
    this.cache.set(storeId, { at, rule, revision, value });
    value.then((inputs) => {
      if (inputs.recalculating) this.cache.delete(storeId);
    }, () => this.cache.delete(storeId));
    return value;
  }

  private async loadStoreInputs(storeId: string, rule: LineRule): Promise<StoreInputs> {
    const store = await this.stores.storeSettings(storeId);
    if (!store) throw new Error('Store not found');
    const today = storeDate(this.now(), store.ianaTimezone);
    const window = dateWindow(addDateDays(today, -(BREAK_EVEN_ECONOMICS_DAYS - 1)), today, store.ianaTimezone);
    const [statement, economics, returnLoss] = await Promise.all([
      this.money.read(storeId, moneyQuerySchema.parse({ days: BREAK_EVEN_ECONOMICS_DAYS, groupBy: 'month', compare: 'false' })),
      this.repository.productEconomics(storeId, window.instantFrom, window.instantTo),
      this.repository.productReturnLoss(storeId, window.instantFrom, window.instantTo),
    ]);
    // Return loss is carried by the products that came back, not spread evenly (AHM-266). The statement's total return loss is
    // shared over the products in proportion to the return loss recorded on their own orders, so the sum still equals the
    // statement. With no return loss recorded on any product's orders there is nothing to share by, and it is spread evenly.
    const recorded = [...returnLoss.values()].reduce((sum, amount) => sum + amount, 0);
    const perProduct = recorded > 0;
    const variable = variableCostRatio(statement.total, {
      returnLossPerProduct: perProduct,
      taxNotRead: taxNotReadIn(statement),
      unreadableLines: rule.discountNet && statement.total.revenue.netRevenue.state !== 'KNOWN',
    });
    // Return loss is shared over all the products together, so one product that waits for its rows makes every product wait.
    const recalculating = economics.some((row) => (row.recalculatingLines ?? 0) > 0);
    const rows = recalculating ? economics.map((row) => ({ ...row, recalculatingLines: Math.max(1, row.recalculatingLines ?? 0) })) : economics;
    const statementLoss = statement.total.costs.returnLoss.knownAmount;
    const withLoss = (row: ProductEconomics): ProductEconomics => ({ ...row, returnLoss: perProduct ? statementLoss * ((returnLoss.get(row.productId) ?? 0) / recorded) : 0 });
    const adCost = adCostFactor(statement.total);
    return { currency: store.currencyCode, variable, recalculating, adCost, products: new Map(rows.map((row: ProductEconomics) => [row.productId, { ...productContribution(withLoss(row), variable), ...(adCost === 1 ? {} : { adCost }) }])) };
  }

  /** What each product leaves per 1 of its revenue before ads, with the return loss it carries (AHM-266). For tests and for surfaces that rank products. */
  async productContributions(storeId: string): Promise<Map<string, ProductContribution>> {
    return (await this.storeInputs(storeId)).products;
  }

  /**
   * One result per entity id. `window` is the ads window the spend and credited orders are read for (store dates), so the
   * numbers match the entity list shown beside them.
   */
  async forEntities(storeId: string, kind: BreakEvenEntityKind, entities: BreakEvenEntityInput[], window: { from: string; to: string }): Promise<Map<string, EntityBreakEven>> {
    const out = new Map<string, EntityBreakEven>();
    if (entities.length === 0) return out;
    const store = await this.stores.storeSettings(storeId);
    if (!store) return out;
    const range = dateWindow(window.from, window.to, store.ianaTimezone);
    const [inputs, links, attributed] = await Promise.all([
      this.storeInputs(storeId),
      this.repository.entityAdLinks(storeId, kind, entities.map((e) => e.id), range.instantFrom, range.instantTo),
      this.repository.attributedResults(storeId, range.instantFrom, range.instantTo, store.currencyCode),
    ]);
    const linksByEntity = new Map<string, EntityAdLinkRow[]>();
    for (const link of links) linksByEntity.set(link.entityId, [...(linksByEntity.get(link.entityId) ?? []), link]);
    const creditedAnywhere = attributed.reduce((sum, row) => sum + row.creditedOrders, 0);

    for (const entity of entities) {
      const rows = linksByEntity.get(entity.id) ?? [];
      const breakEven = this.breakEvenFor(entity, rows, inputs);
      const attributedTrust = this.attributedFor(kind, entity, attributed, creditedAnywhere, inputs.currency);
      const vs = attributedTrust.roas !== null && breakEven.roas !== null ? round(attributedTrust.roas / breakEven.roas - 1) : null;
      out.set(entity.id, { breakEven, attributed: attributedTrust, roasVsBreakEven: vs });
    }
    return out;
  }

  /** Spend per product for each campaign, from the same ad links break-even uses. A campaign with no ads is absent. */
  async campaignProductSpend(storeId: string, campaignIds: string[], window: { from: string; to: string }): Promise<Map<string, CampaignProductSpend>> {
    const out = new Map<string, CampaignProductSpend>();
    if (campaignIds.length === 0) return out;
    const store = await this.stores.storeSettings(storeId);
    if (!store) return out;
    const range = dateWindow(window.from, window.to, store.ianaTimezone);
    const links = await this.repository.entityAdLinks(storeId, 'CAMPAIGN', campaignIds, range.instantFrom, range.instantTo);
    const byAd = new Map<string, EntityAdLinkRow[]>();
    for (const link of links) byAd.set(`${link.entityId}:${link.adId}`, [...(byAd.get(`${link.entityId}:${link.adId}`) ?? []), link]);
    for (const rows of byAd.values()) {
      const first = rows[0]!;
      const productIds = [...new Set(rows.flatMap((r) => (r.productId ? [r.productId] : [])))];
      const entry = out.get(first.entityId) ?? { campaignId: first.entityId, totalSpend: 0, unmappedSpend: 0, products: [] };
      entry.totalSpend += first.spend;
      if (productIds.length === 0) entry.unmappedSpend += first.spend;
      for (const productId of productIds) {
        const share = first.spend / productIds.length;
        const existing = entry.products.find((p) => p.productId === productId);
        if (existing) existing.spend += share;
        else entry.products.push({ productId, spend: share });
      }
      out.set(first.entityId, entry);
    }
    return out;
  }

  /**
   * Orders the Metrico pixel credits to each ad, keyed `${channel}:${platform ad id}` (for example `TIKTOK:123`). Orders the courier
   * brought back are not counted. Null when the pixel credited no order to any paid ad in the window: then there is no first-party
   * result at all, which is Unknown, not zero (AHM-263).
   */
  async creditedOrdersByAd(storeId: string, window: { from: string; to: string }): Promise<Map<string, number> | null> {
    const store = await this.stores.storeSettings(storeId);
    if (!store) return null;
    const range = dateWindow(window.from, window.to, store.ianaTimezone);
    const attributed = await this.repository.attributedResults(storeId, range.instantFrom, range.instantTo, store.currencyCode);
    if (attributed.reduce((sum, row) => sum + row.creditedOrders, 0) === 0) return null;
    const out = new Map<string, number>();
    for (const row of attributed) {
      if (!row.adExternalId) continue;
      const key = `${adChannelOfAcquisition(row.provider)}:${row.adExternalId}`;
      out.set(key, (out.get(key) ?? 0) + row.orders);
    }
    return out;
  }

  /**
   * The products each ad is confirmed to sell, for the ads under these campaigns (AHM-263). An ad with no confident mapping is
   * absent, so a caller never has to guess a product. Read-only.
   */
  async adProducts(storeId: string, campaignIds: string[], window: { from: string; to: string }): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (campaignIds.length === 0) return out;
    const store = await this.stores.storeSettings(storeId);
    if (!store) return out;
    const range = dateWindow(window.from, window.to, store.ianaTimezone);
    const links = await this.repository.entityAdLinks(storeId, 'CAMPAIGN', campaignIds, range.instantFrom, range.instantTo);
    for (const link of links) {
      if (!link.productId) continue;
      const known = out.get(link.adId) ?? [];
      if (!known.includes(link.productId)) known.push(link.productId);
      out.set(link.adId, known);
    }
    return out;
  }

  private breakEvenFor(entity: BreakEvenEntityInput, rows: EntityAdLinkRow[], inputs: StoreInputs): BreakEven {
    const mappedProductIds = new Set(rows.flatMap((row) => (row.productId ? [row.productId] : [])));
    const products = [...mappedProductIds].flatMap((id) => {
      const contribution = inputs.products.get(id);
      return contribution ? [contribution] : [];
    });
    const adIds = new Set(rows.map((row) => row.adId));
    const adSpend = new Map<string, { spend: number; mapped: boolean; hasRows: boolean }>();
    for (const row of rows) {
      const current = adSpend.get(row.adId) ?? { spend: row.spend, mapped: false, hasRows: row.hasSpendRows };
      adSpend.set(row.adId, { ...current, mapped: current.mapped || row.productId !== null });
    }
    const anySpendRows = [...adSpend.values()].some((ad) => ad.hasRows);
    const adSum = [...adSpend.values()].reduce((sum, ad) => sum + ad.spend, 0);
    const own = entity.accountSpend ?? entity.spend;
    const total = own !== null && own > 0 ? Math.max(own, adSum) : adSum;
    const coveredSpend = [...adSpend.values()].filter((ad) => ad.mapped).reduce((sum, ad) => sum + ad.spend, 0);
    const spend = adIds.size > 0 && anySpendRows && total > 0 ? { covered: coveredSpend, total } : null;

    const result = withAdCost(rollUpBreakEven({ products, mappedProductCount: mappedProductIds.size, spend, variable: inputs.variable }), inputs.adCost);
    // The CPA is in the store currency. An ad account in another currency gets the ratio but no CPA.
    if (entity.currency !== null && entity.currency !== inputs.currency && result.cpa !== null) {
      return { ...result, cpa: null, missing: [...result.missing, { code: 'AD_SPEND_BY_AD_UNAVAILABLE', message: `Break-even cost per order is worked in ${inputs.currency}; this ad account uses ${entity.currency}.` }] };
    }
    return result;
  }

  private attributedFor(kind: BreakEvenEntityKind, entity: BreakEvenEntityInput, rows: AttributedResultRow[], creditedAnywhere: number, storeCurrency: string): AttributedTrust {
    const empty = (note: string): AttributedTrust => ({ state: 'UNKNOWN', orders: null, roas: null, orderValueRoas: null, providerRoas: entity.providerRoas, roasGap: null, note });
    if (entity.currency !== null && entity.currency !== storeCurrency) return empty(`Metrico credits orders in ${storeCurrency}; this ad account uses ${entity.currency}, so the two are not compared.`);
    if (creditedAnywhere === 0) return empty('The Metrico pixel credited no order to any paid ad in this window, so there is no first-party result to compare.');
    if (entity.spend === null || entity.spend <= 0) return empty('This entity has no spend in the window.');

    const matches = rows.filter((row) => {
      if (adChannelOfAcquisition(row.provider) !== entity.provider) return false;
      const external = kind === 'CAMPAIGN' ? row.campaignExternalId : kind === 'GROUP' ? row.adGroupExternalId : row.adExternalId;
      return external === entity.providerEntityId;
    });
    const orders = matches.reduce((sum, row) => sum + row.orders, 0);
    const returnedOrders = matches.reduce((sum, row) => sum + row.returnedOrders, 0);
    const movingOrders = matches.reduce((sum, row) => sum + row.movingOrders, 0);
    const orderValue = matches.reduce((sum, row) => sum + row.orderValue, 0);
    const withRevenue = matches.reduce((sum, row) => sum + row.ordersWithNetRevenue, 0);
    const netRevenue = matches.reduce((sum, row) => sum + (row.netRevenue ?? 0), 0);
    const orderValueRoas = round(orderValue / entity.spend);
    const unknownRevenue = REASON_ORDER.find((reason) => matches.some((row) => row.unknownRevenue === reason)) ?? null;
    // Part of the revenue over all of the spend would look like a bad ad, so one unknown order makes the ROAS unknown.
    const roas = unknownRevenue ? null : orders === 0 ? 0 : withRevenue === 0 ? null : round(netRevenue / entity.spend);
    const state: AttributedTrust['state'] = unknownRevenue ? 'UNKNOWN' : orders > 0 && withRevenue < orders ? 'PARTIAL' : 'KNOWN';
    const gap = entity.providerRoas !== null && orderValueRoas > 0 ? round(entity.providerRoas / orderValueRoas - 1) : null;
    return {
      state,
      orders,
      roas,
      orderValueRoas,
      providerRoas: entity.providerRoas,
      returnedOrders,
      stillMovingShare: orders > 0 ? round(movingOrders / orders) : null,
      roasGap: gap,
      unknownReason: unknownRevenue,
      note: unknownRevenue === 'RECALCULATING' ? 'Product revenue is being recalculated after a change in how sales are counted, so the return on this ad is not known yet.' : unknownRevenue === 'TAX_NOT_READ' ? 'The tax in the price of an order credited to this ad is not read from Shopify yet, so the return on it without tax is not known.' : unknownRevenue ? 'An order line credited to this ad cannot be read after its discounts and refunds, so the return on it is not known.' : 'Metrico counts Shopify orders its own pixel credited to this ad, leaving out parcels the courier brought back. The platform counts what it reports. The two use different attribution, so a gap is expected; a large one lowers confidence.',
    };
  }
}

export const breakEvenService = new BreakEvenService();
