import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays, startOfStoreDate, storeDate } from '../../lib/store-dates.js';
import { DEMO_HISTORY_DAYS } from './demo.config.js';
import { seedDemoCash } from './demo.cash.js';
import { seedDemoCourier, type DemoCourierOrder, type DemoScenario } from './demo.courier.js';
import { seedDemoExpenses } from './demo.expenses.js';
import { seedDemoBrain } from './demo.brain.js';
import { addDemoShippingAndDiscounts, seedDemoCustomersAndRegions, seedDemoEventDelivery } from './demo.everyday.js';
import { seedDemoProductStories, seedDemoProductWithoutCost } from './demo.products.js';
import { seedDemoStockHistory } from './demo.advice.js';
import { seedDemoPurchases } from './demo.purchases.js';
import { demoCardGateway, seedDemoGateways } from './demo.gateways.js';
import { seedDemoReturns } from './demo.returns.js';
import { addDemoVat, DEMO_COST_VAT, demoEnteredCost, demoShareWithoutVat, seedDemoVatInvoices } from './demo.vat.js';
import { CAMPAIGN_TRAFFIC_DAYS, campaignTrafficTotals, demoUtm, seedDemoCampaignTraffic, seedDemoSessions, type DemoCampaignTraffic, type DemoSessionPurchase } from './demo.sessions.js';
import { seedDemoVisits } from './demo.visits.js';

// Only explicitly selected catalog fields cross from live storage into the simulation.
export type DemoCatalog = {
  store: {
    id: string;
    name: string;
    shopifyShopId: string;
    myshopifyDomain: string;
    currencyCode: string;
    ianaTimezone: string;
  };
  products: Array<{
    id: string;
    shopifyProductId: string;
    title: string;
    handle: string | null;
    imageUrl?: string | null;
    variants: Array<{
      id: string;
      shopifyVariantId: string;
      title: string;
      price: Prisma.Decimal | number | null;
      sku: string | null;
    }>;
  }>;
};
export function demoId(key: string) {
  const h = createHash('sha256').update(`metrico-demo-v1:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const round = (n: number) => Math.round(n * 100) / 100;
const DEMO_COD_GATEWAY_KEY = 'cash_on_delivery';
const DEMO_BANK_GATEWAY_KEY = 'bank_transfer';
/** Days ago with one order by bank transfer that the customer has not paid. The last one was paid in part, only without a courier. */
const DEMO_UNPAID_DAYS = [2, 6, 13];
const DEMO_PAID_IN_PART_DAY = 40;
const DEMO_WALLET_GATEWAY_KEY = 'wallet';
/** Days ago with one order paid through two companies, only without a courier: nobody can say what each of them holds. */
const DEMO_TWO_COMPANIES_DAY = 4;
/** One purchase in this many has its visits materialized (35 each); the rest are orders and ad results only. */
const SESSION_EVERY = 8;
/**
 * `no-courier` is a store with Shopify and ads only. `courier` adds a connected courier with a shipment for every order, so the
 * delivery, cash-on-delivery and return numbers (and what depends on them) come from simulated parcels, not from a fixture.
 */
export async function seedDemo(client: PrismaClient, catalog: DemoCatalog, now = new Date(), scenario: DemoScenario = 'no-courier') {
  const s = catalog.store;
  const id = (key: string) => demoId(`${s.id}:${key}`);
  const today = storeDate(now, s.ianaTimezone);
  const oldestDay = DEMO_HISTORY_DAYS - 1;
  const start = new Date(`${addDateDays(today, -oldestDay)}T00:00:00Z`);
  await client.store.create({
    data: {
      ...s,
      name: `${s.name} · Demo`,
      inventoryIntelligenceMode: 'TRUSTED',
      inventoryReviewedAt: now,
      shopifyCreatedAt: start,
      // One store gets its VAT back and the other does not, so both ways to count an expense can be looked at.
      getsVatBack: scenario === 'courier',
      unitCostVatPercent: DEMO_COST_VAT,
      unitCostVatOnTop: scenario !== 'courier',
    },
  });
  const shop = await client.shopifyConnection.create({
    data: {
      id: id('shopify'),
      storeId: s.id,
      accessTokenCiphertext: 'DEMO_NO_CREDENTIALS',
      apiVersion: 'demo',
      scopes: ['read_orders', 'read_all_orders', 'read_products', 'read_inventory'],
      lastSyncedAt: now,
      installedAt: start,
    },
  });
  const tt = await client.adConnection.create({
    data: {
      id: id('tiktok'),
      storeId: s.id,
      provider: 'TIKTOK',
      accessTokenCiphertext: 'DEMO_NO_CREDENTIALS',
      apiVersion: 'demo',
      lastSyncedAt: now,
    },
  });
  await client.syncRun.createMany({
    data: [
      {
        provider: 'SHOPIFY',
        shopifyConnectionId: shop.id,
        resourceType: 'OrdersRefunds',
        mode: 'INITIAL',
        apiVersion: 'demo',
        status: 'SUCCEEDED',
        finishedAt: now,
        recordsRead: 30,
        recordsWritten: 30,
      },
      {
        provider: 'TIKTOK',
        adConnectionId: tt.id,
        resourceType: 'AdInsightsDaily',
        mode: 'HISTORICAL',
        apiVersion: 'demo',
        status: 'SUCCEEDED',
        finishedAt: now,
      },
    ],
  });
  const accountId = id('account');
  await client.advertisingAccount.create({
    data: {
      id: accountId,
      storeId: s.id,
      provider: 'TIKTOK',
      providerEntityId: 'demo-tiktok-advertiser',
      name: 'Demo · TikTok Growth',
      status: 'ACTIVE',
      currency: s.currencyCode,
      timezone: s.ianaTimezone,
      lastSyncedAt: now,
    },
  });
  await client.tikTokAdvertiser.create({
    data: {
      id: accountId,
      storeId: s.id,
      adConnectionId: tt.id,
      advertiserId: 'demo-tiktok-advertiser',
      selected: true,
      name: 'Demo · TikTok Growth',
      status: 'ACTIVE',
      currency: s.currencyCode,
      timezone: s.ianaTimezone,
      lastSyncedAt: now,
    },
  });
  const location = await client.location.create({
    data: {
      id: id('location'),
      storeId: s.id,
      shopifyLocationId: 'demo-location',
      name: 'Demo warehouse',
      fulfillsOnlineOrders: true,
      shipsInventory: true,
    },
  });
  const collection = await client.collection.create({
    data: {
      id: id('collection'),
      storeId: s.id,
      shopifyCollectionId: 'demo-collection',
      title: 'Demo · Featured products',
      handle: 'demo-featured',
    },
  });
  // Stock tells a story per product (AHM-258): the third is nearly out, the second best seller is thin enough that a bigger ad budget
  // would empty it before a reorder could arrive, and the fifth stopped selling and sits on stock.
  const stockFor = (index: number) => {
    if (index === Math.min(2, catalog.products.length - 1)) return 1;
    if (index === 1) return 25;
    // These two also sell without ads, so the same days of cover take more pieces.
    if (index === 0 || index === 3) return scenario === 'courier' ? 150 : 90;
    return 40;
  };
  // Product margins differ so the Products screen has something to sort (AHM-267): the best sellers and the low-stock product keep the
  // 65% margin the ad decisions are written against, the second best seller leaves about 45%, and the fifth (slow-moving stock) about 20%.
  // The courier store counts sales without VAT, so there the cost is a share of the price without it.
  // The ad stories do not depend on the second and fifth margins staying put.
  const costShareFor = (index: number) => (index === 1 ? 0.55 : index === 4 ? 0.8 : 0.35);
  const variants: Array<{
    productId: string;
    variantId: string;
    shopifyProductId: string;
    shopifyVariantId: string;
    price: number;
    title: string;
  }> = [];
  for (const [index, p] of catalog.products.entries()) {
    await client.product.create({
      data: {
        id: p.id,
        storeId: s.id,
        shopifyProductId: p.shopifyProductId,
        title: p.title,
        handle: p.handle,
        ...(p.imageUrl
          ? { rawJson: { featuredMedia: { preview: { image: { url: p.imageUrl } } } } }
          : {}),
        status: 'ACTIVE',
        tracksInventory: true,
        totalInventory: stockFor(index),
        publishedAt: start,
      },
    });
    await client.productCollection.create({
      data: { productId: p.id, collectionId: collection.id },
    });
    for (const v of p.variants) {
      const price = Number(v.price) > 0 ? Number(v.price) : 49;
      variants.push({
        productId: p.id,
        variantId: v.id,
        shopifyProductId: p.shopifyProductId,
        shopifyVariantId: v.shopifyVariantId,
        price,
        title: p.title,
      });
      await client.productVariant.create({
        data: {
          id: v.id,
          storeId: s.id,
          productId: p.id,
          shopifyVariantId: v.shopifyVariantId,
          title: v.title,
          sku: v.sku,
          price,
          availableForSale: true,
          inventoryPolicy: 'DENY',
          inventoryQuantity: stockFor(index),
        },
      });
      await client.variantCost.create({
          data: {
            variantId: v.id,
            amount: demoEnteredCost(price * costShareFor(index) * (scenario === 'courier' ? demoShareWithoutVat(index) : 1), scenario),
            currency: s.currencyCode,
            source: 'MANUAL',
            effectiveFrom: start,
          },
        });
      const item = await client.inventoryItem.create({
        data: {
          id: id(`inventory:${v.id}`),
          storeId: s.id,
          variantId: v.id,
          shopifyInventoryItemId: `demo-item-${v.shopifyVariantId}`,
          tracked: true,
        },
      });
      await client.inventoryLevelCurrent.create({
        data: {
          inventoryItemId: item.id,
          locationId: location.id,
          available: stockFor(index),
          onHand: stockFor(index),
          lastReconciledAt: now,
        },
      });
    }
  }
  const dailyBudget = round(
    (variants.reduce((sum, item) => sum + item.price, 0) / variants.length) * 0.5,
  );
  const averagePrice = variants.reduce((sum, item) => sum + item.price, 0) / variants.length;
  // What a merchant would have set up: a flat shipping cost per order and one card fee rule. Without them every campaign would
  // say its break-even is unknown, so the demo seeds them and the decisions can be judged.
  const flatShipping = Math.max(1, round(averagePrice * 0.05));
  // They start before the demo's history: a few older sales are in the 90 days that ad advice reads costs over.
  const rulesFrom = new Date(`${addDateDays(today, -90)}T00:00:00Z`);
  // With a courier the courier's own fee on each parcel is the shipping cost; without one the merchant's flat rule is.
  await client.shippingCostSetting.create({
    data:
      scenario === 'courier'
        ? { storeId: s.id, source: 'COURIER', effectiveFrom: rulesFrom }
        : { storeId: s.id, source: 'MERCHANT_RULE', defaultAmount: flatShipping, currencyCode: s.currencyCode, effectiveFrom: rulesFrom },
  });
  const card = demoCardGateway(scenario);
  await client.paymentFeeRule.create({
    data: {
      storeId: s.id,
      gatewayKey: card.key,
      displayName: card.name,
      version: 1,
      percent: 2.9,
      fixedAmount: round(averagePrice * 0.005),
      currencyCode: s.currencyCode,
      effectiveFrom: rulesFrom,
    },
  });
  await client.paymentFeeRule.create({
    data: { storeId: s.id, gatewayKey: DEMO_BANK_GATEWAY_KEY, displayName: 'Bank transfer', version: 1, percent: 0, fixedAmount: 0, currencyCode: s.currencyCode, effectiveFrom: rulesFrom },
  });
  // Cash on delivery moves no card money: the courier charges its own collection fee, which sits on the shipment.
  await client.paymentFeeRule.create({
    data: {
      storeId: s.id,
      gatewayKey: DEMO_COD_GATEWAY_KEY,
      displayName: 'Cash on delivery',
      version: 1,
      percent: 0,
      fixedAmount: 0,
      currencyCode: s.currencyCode,
      effectiveFrom: rulesFrom,
    },
  });
  if (scenario !== 'courier')
    await client.paymentFeeRule.create({
      data: { storeId: s.id, gatewayKey: DEMO_WALLET_GATEWAY_KEY, displayName: 'Wallet payments', version: 1, percent: 2, fixedAmount: 0, currencyCode: s.currencyCode, effectiveFrom: rulesFrom },
    });
  // Two price changes on the same day (day 31, so 28 days of orders fit on each side): the best seller went up, the second best seller
  // was cut. Order counts do not depend on the price, so the first leaves more profit a day since and the second leaves less.
  // Both steps are large because about 50 orders a side can only show a large difference, and with a courier parcels still come back.
  const PRICE_CHANGE_DAY = 31;
  const oldPriceShare = new Map([[catalog.products[0]?.id, 0.7], [catalog.products[1]?.id, 1.35]]);
  const oldPriceOf = (item: { productId: string; price: number }) => round(item.price * (oldPriceShare.get(item.productId) ?? 1));
  const priceOn = (item: { productId: string; price: number }, day: number) => (day > PRICE_CHANGE_DAY ? oldPriceOf(item) : item.price);
  const productAt = (index: number) => catalog.products[Math.min(index, catalog.products.length - 1)]!;
  const variantsOf = (...indexes: number[]) => {
    const ids = new Set(indexes.map((index) => productAt(index).id));
    return variants.filter((item) => ids.has(item.productId));
  };
  // A supplier with an order on its way and a plan. Not on the second product: its thin stock is what holds the best-sellers campaign.
  const purchaseVariant = (index: number) => {
    const first = variantsOf(index)[0]!;
    return { productId: first.productId, variantId: first.variantId, title: first.title, unitCost: round(first.price * costShareFor(index)) };
  };
  if (variants.length > 0) await seedDemoPurchases(client, { storeId: s.id, currencyCode: s.currencyCode, today, id, ordered: purchaseVariant(0), planned: purchaseVariant(2), scenario });
  await seedDemoStockHistory(client, { storeId: s.id, today, products: variantsOf(0, 3).map((item, i) => ({ variantId: item.variantId, available: stockFor(i === 0 ? 0 : 3), unitsPerDay: 3 })) });
  await seedDemoBrain(client, { storeId: s.id, today, now, id, averagePrice, heroProductId: (variants[2] ?? variants[0])?.productId ?? null, scenario });
  await seedDemoCash(client, { storeId: s.id, currencyCode: s.currencyCode, today, now, id, averagePrice, courier: scenario === 'courier' });
  // Stands for the person who closed a month in the demo (docs/MONTH_CLOSING.md). It cannot sign in: this database is temporary.
  await client.user.create({ data: { id: demoId('demo-owner'), name: 'Demo owner', email: 'owner@demo.invalid' } });
  await seedDemoExpenses(client, { storeId: s.id, currencyCode: s.currencyCode, today, now, id, averagePrice, scenario });
  await seedDemoVatInvoices(client, { storeId: s.id, currencyCode: s.currencyCode, today, id, averagePrice });
  // Metrico sets these two itself once it has read the tax of every order. Without a courier a few orders are not read yet.
  if (scenario === 'courier') for (const key of ['order-discount-net', 'sales-without-tax']) await client.storeFeatureFlag.create({ data: { storeId: s.id, key, enabled: true } });
  // Its cost was never filled in, on purpose: the campaign that advertises it shows the "fill in your costs" card (AHM-256).
  const giftBox = await seedDemoProductWithoutCost(client, { storeId: s.id, currencyCode: s.currencyCode, timeZone: s.ianaTimezone, today, now, start, id, averagePrice, locationId: location.id, collectionId: collection.id, gateway: card });
  // One campaign per story. `ordersPerDay` is per ad; spend follows from it and the ROAS the story needs (0 ROAS means it sells nothing).
  const scenarios: Array<{
    name: string;
    /** What its buyers buy, and what its ads show unless `advertises` says otherwise. */
    products: number[];
    advertises?: typeof giftBox.linked;
    ordersPerDay: number;
    roas: (recent: boolean) => number;
    fatigue?: boolean;
  }> = [
    // With a courier the refused parcels are a cost, so a campaign needs more before it has room to grow.
    { name: 'Prospecting · Best sellers', products: [0, 1], ordersPerDay: 1, roas: () => (scenario === 'courier' ? 5 : 4.2) },
    { name: 'Retargeting · Creative fatigue', products: [1, 0], ordersPerDay: 0.7, roas: (recent) => (recent ? 0.85 : 3.4), fatigue: true },
    { name: 'Catalog · Low stock', products: [2], ordersPerDay: 0.5, roas: () => 2 },
    { name: 'Catalog · Costs missing', products: [catalog.products.length > 3 ? 3 : 0], advertises: giftBox.linked, ordersPerDay: 0.5, roas: () => 3 },
    { name: 'Prospecting · No purchases', products: [0, 1], ordersPerDay: 0.6, roas: () => 0 },
  ];
  /**
   * How each ad's video performs, so the creative rules have something real to read (AHM-263). Every creative is a 21-second
   * video with a steady hook around 32% and a 42% hold, with a small deterministic spread so no two ads are identical. Three stories
   * are told on purpose, each as "before this week" and "this week" because the demo has fewer than three comparable creatives per
   * product, so a creative is judged against its own earlier weeks: a re-cut whose hook collapsed, a creative that wears out
   * (its frequency climbs and its click rate falls week after week), and a re-cut that beats its earlier self at every step.
   * `orders` scales an ad's order rate so the winner has enough credited orders.
   */
  type Pair = [before: number, now: number];
  const CREATIVE_STORIES: Record<string, { hook?: Pair; hold?: Pair; ctr?: Pair; orders?: number; label: string }> = {
    '0:0': { hook: [0.31, 0.43], hold: [0.42, 0.47], ctr: [0.018, 0.026], orders: 1.6, label: 'Re-cut that wins' },
    '0:1': { hook: [0.33, 0.13], label: 'Weak hook' },
    '1:0': { label: 'Wears out' },
  };
  const creativeStory = (scenario: number, a: number) => CREATIVE_STORIES[`${scenario}:${a}`] ?? null;
  const adRows: Array<{
    id: string;
    campaignId: string;
    groupId: string;
    scenario: number;
    adIndex: number;
    product: (typeof variants)[number];
  }> = [];
  for (let c = 0; c < scenarios.length; c++) {
    const campaignId = id(`campaign:${c}`);
    const name = `Demo · ${scenarios[c]!.name}`;
    await client.advertisingCampaign.create({
      data: {
        id: campaignId,
        accountId,
        providerEntityId: `demo-campaign-${c}`,
        name,
        status: 'ENABLE',
        effectiveStatus: 'ACTIVE',
        objective: 'WEB_CONVERSIONS',
        budgetMode: 'DAILY',
        budgetAmount: dailyBudget,
        providerCreatedAt: start,
      },
    });
    await client.tikTokCampaign.create({
      data: {
        id: campaignId,
        advertiserDbId: accountId,
        tiktokCampaignId: `demo-campaign-${c}`,
        name,
        objectiveType: 'WEB_CONVERSIONS',
        operationStatus: 'ENABLE',
        secondaryStatus: 'CAMPAIGN_STATUS_ENABLE',
      },
    });
    for (let g = 0; g < 1; g++) {
      const groupId = id(`group:${c}:${g}`);
      const groupName = `Demo · ${g === 0 ? 'Broad audience' : 'Interest audience'} · ${c + 1}`;
      await client.advertisingGroup.create({
        data: {
          id: groupId,
          accountId,
          campaignId,
          providerEntityId: `demo-group-${c}-${g}`,
          name: groupName,
          kind: 'AD_GROUP',
          status: 'ENABLE',
          effectiveStatus: 'ACTIVE',
          optimizationGoal: 'CONVERT',
          budgetAmount: dailyBudget,
          budgetMode: 'DAILY',
        },
      });
      await client.tikTokAdGroup.create({
        data: {
          id: groupId,
          advertiserDbId: accountId,
          campaignId,
          tiktokAdGroupId: `demo-group-${c}-${g}`,
          name: groupName,
          operationStatus: 'ENABLE',
          optimizationGoal: 'CONVERT',
        },
      });
      for (let a = 0; a < 2; a++) {
        const candidates = variantsOf(...scenarios[c]!.products);
        const sold = candidates[a % candidates.length]!;
        const product = scenarios[c]!.advertises ?? sold;
        const adId = id(`ad:${c}:${g}:${a}`);
        const adName = `Demo · ${product.title} · ${a === 0 ? 'Product story' : 'Customer review'}`;
        const landingPageUrl = `https://${s.myshopifyDomain}/products/${'handle' in product ? product.handle : (catalog.products.find((p) => p.id === product.productId)?.handle ?? '')}?variant=${product.shopifyVariantId.split('/').at(-1)}`;
        const evidence = {
          demo: true,
          shopifyProductId: product.shopifyProductId,
          shopifyVariantId: product.shopifyVariantId,
        };
        const creativeId = id(`creative:${c}:${g}:${a}`);
        await client.advertisingCreative.create({
          data: {
            id: creativeId,
            accountId,
            providerEntityId: `demo-creative-${c}-${g}-${a}`,
            name: `${product.title} · ${a === 0 ? 'Product story' : 'Customer review'}`,
            title: product.title,
            callToActionType: 'SHOP_NOW',
            videoId: `demo-video-${c}-${g}-${a}`,
            providerData: { demo: true, videoLengthSeconds: 21 },
            providerCreatedAt: start,
          },
        });
        await client.advertisingAd.create({
          data: {
            id: adId,
            accountId,
            campaignId,
            groupId,
            creativeId,
            providerEntityId: `demo-ad-${c}-${g}-${a}`,
            name: adName,
            status: 'ENABLE',
            effectiveStatus: 'ACTIVE',
            format: 'SINGLE_VIDEO',
            landingPageUrl,
            targetScope: 'VARIANT',
            targetScopeConfidence: 1,
            targetScopeEvidence: evidence,
          },
        });
        await client.tikTokAd.create({
          data: {
            id: adId,
            advertiserDbId: accountId,
            campaignId,
            adGroupId: groupId,
            tiktokAdId: `demo-ad-${c}-${g}-${a}`,
            name: adName,
            operationStatus: 'ENABLE',
            adFormat: 'SINGLE_VIDEO',
            landingPageUrl,
            targetScope: 'VARIANT',
            targetScopeConfidence: 1,
            targetScopeEvidence: evidence,
          },
        });
        await client.advertisingProductMapping.create({
          data: {
            adId,
            productId: product.productId,
            variantId: product.variantId,
            granularity: 'VARIANT',
            source: 'MANUAL',
            confidence: 1,
            isMerchantConfirmed: true,
            validFrom: start,
            providerProductId: product.shopifyVariantId,
            evidenceJson: evidence,
          },
        });
        await client.tikTokAdProductMapping.create({
          data: {
            tiktokAdId: adId,
            productId: product.productId,
            variantId: product.variantId,
            granularity: 'VARIANT',
            source: 'MANUAL',
            confidence: 1,
            isMerchantConfirmed: true,
            validFrom: start,
            evidenceJson: evidence,
          },
        });
        adRows.push({ id: adId, campaignId, groupId, scenario: c, adIndex: a, product: sold });
      }
    }
  }
  const metrics: Prisma.AdvertisingDailyMetricCreateManyInput[] = [];
  const native: Prisma.TikTokInsightDailyCreateManyInput[] = [];
  const orders: Prisma.OrderCreateManyInput[] = [];
  const lines: Prisma.OrderLineItemCreateManyInput[] = [];
  const behavior: Prisma.StorefrontBehaviorDailyCreateManyInput[] = [];
  const attribution: Prisma.StorefrontAttributionDailyCreateManyInput[] = [];
  const sessionPurchases: DemoSessionPurchase[] = [];
  // Paid visits per campaign for the last two complete days of data (AHM-260). Four campaigns behave like a working funnel; the
  // "No purchases" campaign loses most visitors before they reach a product, so its landing page, not its ad, is what to fix.
  const campaignTraffic: DemoCampaignTraffic[] = scenarios.map((story, c) =>
    c === scenarios.length - 1
      ? { campaignExternalId: `demo-campaign-${c}`, utmCampaign: demoUtm(story.name), perDay: 15, productViews: 3, addToCarts: 1, checkoutStarts: 0, checkoutCompletes: 0 }
      : { campaignExternalId: `demo-campaign-${c}`, utmCampaign: demoUtm(story.name), perDay: 15, productViews: 14, addToCarts: 3, checkoutStarts: 2, checkoutCompletes: 1 },
  );
  const trafficDates: string[] = [];
  const gateways: Prisma.OrderPaymentGatewayCreateManyInput[] = [];
  const credits: Prisma.OrderAttributionEvidenceCreateManyInput[] = [];
  const carry = new Map<string, number>();
  const courierOrders: DemoCourierOrder[] = [];
  const productIndexOf = new Map(catalog.products.map((product, index) => [product.id, index]));
  let orderSequence = 0;
  let twoCompaniesLeft = scenario !== 'courier';
  const unpaidDays = new Map(DEMO_UNPAID_DAYS.map((daysAgo) => [daysAgo, 'PENDING']));
  if (scenario !== 'courier') unpaidDays.set(DEMO_PAID_IN_PART_DAY, 'PARTIALLY_PAID');
  let organicSequence = 0;
  // With a courier some parcels come back and sales are counted without VAT, so it takes more of them to earn about the same share.
  const organicScale = scenario === 'courier' ? 1.8 : 1;
  /** Product index and orders a day without an ad. */
  const ORGANIC_PER_DAY: Array<[number, number]> = [[0, 1.2 * organicScale], [Math.min(3, catalog.products.length - 1), 1.4 * organicScale]];
  const organicCarry = new Map<number, number>();
  for (let day = oldestDay; day >= 0; day--) {
    const dateText = addDateDays(today, -day);
    const date = new Date(`${dateText}T00:00:00Z`);
    let purchaseCount = 0;
    const aggregate = new Map<
      string,
      {
        level: 'ACCOUNT' | 'CAMPAIGN' | 'GROUP';
        campaignId?: string;
        groupId?: string;
        spend: number;
        impressions: bigint;
        clicks: bigint;
        conversions: number;
        conversionValue: number;
      }
    >();
    const productPurchases = new Map<string, number>();
    for (const [i, ad] of adRows.entries()) {
      const recent = day < 30;
      const story = scenarios[ad.scenario]!;
      const price = priceOn(ad.product, day);
      const roas = story.roas(recent);
      const wave = 1 + Math.sin((oldestDay - day) * 0.71 + i) * 0.12;
      // Orders arrive at a steady rate per ad (the remainder carries to the next day), and spend is what that rate costs at the story's ROAS.
      const cstory = creativeStory(ad.scenario, ad.adIndex);
      const ordersPerDay = story.ordersPerDay * (cstory?.orders ?? 1);
      const owed = (carry.get(ad.id) ?? i * 0.37 % 1) + ordersPerDay;
      const conversions = roas > 0 ? Math.floor(owed) : 0;
      carry.set(ad.id, owed - Math.floor(owed));
      const conversionValue = round(price * conversions);
      const spend = round((ordersPerDay * price) / (roas > 0 ? roas : 2));
      const fatigued = story.fatigue === true && recent;
      // A worn-out creative does not fall off a cliff: over its last 30 days its frequency climbs and its click rate sinks a little each day.
      const wear = fatigued && ad.adIndex === 0 ? Math.min(1, (30 - day) / 30) : 0;
      const impressions = BigInt(Math.round(800 * wave * (fatigued ? 1.35 : 1)));
      const thisWeek = day <= 7;
      const pick = (pair: Pair | undefined, fallback: number) => (pair ? (thisWeek ? pair[1] : pair[0]) : fallback);
      const clickRate = pick(cstory?.ctr, 0.018) * (fatigued ? 1 - 0.67 * (ad.adIndex === 0 ? wear : 1) : 1);
      const clicks = BigInt(Math.round(Number(impressions) * clickRate));
      const frequency = fatigued ? (ad.adIndex === 0 ? round(1.6 + 3.2 * wear) : 4.8) : 1.6;
      // Video checkpoints as TikTok reports them: 2-second views (the hook), 6-second views (the hold) and the quartiles of plays.
      const spread = ((i * 7) % 5) / 100 - 0.02;
      const hookRate = pick(cstory?.hook, 0.32 + spread);
      const holdRate = pick(cstory?.hold, 0.42 + spread);
      const imp = Number(impressions);
      const plays = Math.round(imp * 0.62);
      const hookViews = Math.round(imp * hookRate);
      const video = {
        videoPlayActions: plays,
        videoWatched2s: hookViews,
        videoWatched6s: Math.round(hookViews * holdRate),
        videoViewsP25: Math.round(hookViews * 0.8),
        videoViewsP50: Math.round(hookViews * 0.55),
        videoViewsP75: Math.round(hookViews * 0.38),
        videoViewsP100: Math.round(hookViews * 0.22),
      };
      const row = {
        accountId,
        campaignId: ad.campaignId,
        groupId: ad.groupId,
        adId: ad.id,
        date,
        currency: s.currencyCode,
        spend,
        impressions,
        clicks,
        conversions,
        conversionValue,
        frequency,
        syncedAt: now,
      };
      metrics.push({ ...row, providerMetrics: video, metricKey: `demo:${ad.id}:${dateText}`, level: 'AD' });
      native.push({
        advertiserDbId: accountId,
        campaignId: ad.campaignId,
        adGroupId: ad.groupId,
        adId: ad.id,
        date,
        accountCurrency: s.currencyCode,
        spend,
        impressions,
        clicks,
        conversions,
        conversionValue,
        frequency: row.frequency,
        ...video,
        insightKey: `demo:${ad.id}:${dateText}`,
        level: 'AD',
        syncedAt: now,
      });
      for (const [key, level, campaignId, groupId] of [
        [accountId, 'ACCOUNT', undefined, undefined],
        [ad.campaignId, 'CAMPAIGN', ad.campaignId, undefined],
        [ad.groupId, 'GROUP', ad.campaignId, ad.groupId],
      ] as const) {
        const total = aggregate.get(key) ?? {
          level,
          campaignId,
          groupId,
          spend: 0,
          impressions: 0n,
          clicks: 0n,
          conversions: 0,
          conversionValue: 0,
        };
        total.spend += spend;
        total.impressions += impressions;
        total.clicks += clicks;
        total.conversions += conversions;
        total.conversionValue += conversionValue;
        aggregate.set(key, total);
      }
      // Separate simulated commerce evidence: the orders the ad sold, each credited to it by the pixel. Never reuse provider totals as revenue.
      for (let n = 0; n < conversions; n++) {
        const sequence = orderSequence++;
        const orderId = id(`order:${dateText}:${i}:${n}`);
        const unpaid = unpaidDays.get(day);
        unpaidDays.delete(day);
        // Midday in the store's timezone, but never later than now: an order cannot be placed in the future.
        const processedAt = new Date(
          Math.min(
            startOfStoreDate(dateText, s.ianaTimezone).getTime() + 12 * 3600000 + i * 60000 + n * 1000,
            now.getTime() - (i + 1) * 60000 - n * 1000,
          ),
        );
        orders.push({
          id: orderId,
          storeId: s.id,
          shopifyOrderId: `demo-order-${dateText}-${i}-${n}`,
          name: `Demo #${dateText}-${i}-${n}`,
          shopifyCreatedAt: processedAt,
          processedAt,
          currencyCode: s.currencyCode,
          currentTotalAmount: price,
          currentSubtotalAmount: price,
          currentTotalDiscountsAmount: 0,
          // What customers paid for shipping, and discounts, come from `addDemoShippingAndDiscounts`.
          currentShippingAmount: 0,
          currentSubtotalLineItemsQuantity: 1,
          displayFinancialStatus: unpaid ?? 'PAID',
          displayFulfillmentStatus: 'FULFILLED',
          customerOrderIndex: sequence % 6 === 0 ? 2 : 1,
          sourceName: 'web',
          rawJson: { demo: true },
        });
        // With a courier most customers pay on delivery, as they do in the markets couriers like Bosta serve. Without one a few do.
        const cod = !unpaid && sequence % 10 < (scenario === 'courier' ? 7 : 1);
        const twoCompanies = twoCompaniesLeft && !unpaid && !cod && day === DEMO_TWO_COMPANIES_DAY;
        if (twoCompanies) {
          twoCompaniesLeft = false;
          gateways.push({ storeId: s.id, orderId, gatewayKey: DEMO_WALLET_GATEWAY_KEY, gatewayName: 'Wallet payments', amount: round(price / 2) });
        }
        gateways.push({
          storeId: s.id,
          orderId,
          gatewayKey: unpaid ? DEMO_BANK_GATEWAY_KEY : cod ? DEMO_COD_GATEWAY_KEY : card.key,
          gatewayName: unpaid ? 'Bank transfer' : cod ? 'Cash on delivery' : card.name,
          amount: twoCompanies ? round(price - round(price / 2)) : price,
        });
        if (scenario === 'courier')
          courierOrders.push({
            orderId,
            name: `Demo #${dateText}-${i}-${n}`,
            processedAt,
            price,
            productIndex: productIndexOf.get(ad.product.productId) ?? 0,
            cod,
            sequence,
          });
        credits.push({
          storeId: s.id,
          orderId,
          version: 1,
          model: 'LAST_PAID_TOUCH',
          modelVersion: 1,
          lookbackDays: 7,
          reason: 'INITIAL',
          orderPlacedAt: processedAt,
          computedAt: processedAt,
          state: 'ATTRIBUTED',
          channel: 'PAID_SOCIAL',
          provider: 'TIKTOK',
          paid: true,
          basis: 'LAST_PAID_TOUCH',
          touchCount: 1,
          winningIndex: 0,
          touches: [
            {
              provider: 'TIKTOK',
              channel: 'PAID_SOCIAL',
              campaignExternalId: `demo-campaign-${ad.scenario}`,
              adGroupExternalId: `demo-group-${ad.scenario}-0`,
              adExternalId: `demo-ad-${ad.scenario}-0-${adRows.filter((row) => row.scenario === ad.scenario).indexOf(ad)}`,
            },
          ],
          inputHash: createHash('sha256').update(orderId).digest('hex'),
        });
        lines.push({
          orderId,
          productId: ad.product.productId,
          variantId: ad.product.variantId,
          shopifyLineItemId: `demo-line-${i}-${dateText}-${n}`,
          shopifyProductId: ad.product.shopifyProductId,
          shopifyVariantId: ad.product.shopifyVariantId,
          title: ad.product.title,
          quantity: 1,
          currentQuantity: 1,
          originalUnitPrice: price,
          originalTotal: price,
          discountedTotal: price,
          discountedUnitPriceAfterAllDiscounts: price,
          totalDiscount: 0,
          discountAllocations: [],
        });
        // Only some purchases get their 35 visits materialized; the funnel below counts exactly those, so the two always agree.
        if (sequence % SESSION_EVERY === 0) {
          sessionPurchases.push({
            key: `${dateText}:${i}:${n}`,
            recent,
            orderId,
            shopifyOrderId: `demo-order-${dateText}-${i}-${n}`,
            processedAt,
            campaignExternalId: `demo-campaign-${ad.scenario}`,
            utmCampaign: demoUtm(scenarios[ad.scenario]!.name),
            product: {
              ...ad.product,
              handle: catalog.products.find((product) => product.id === ad.product.productId)?.handle ?? null,
            },
          });
          purchaseCount += 1;
          productPurchases.set(
            ad.product.productId,
            (productPurchases.get(ad.product.productId) ?? 0) + 1,
          );
        }
      }
    }
    // Orders no ad brought. The fifth product sold only this way until about five weeks ago and has not sold since: slow-moving stock with a
    // known margin and no ad spend, which is what the overstock rule looks for (AHM-258). The best seller and the fourth product also sell on
    // their own every day, as they do in a healthy store: that is what makes the demo store earn money while one campaign loses it.
    const organic: Array<(typeof variants)[number]> = [];
    const stalled = catalog.products.length > 4 ? variants.find((item) => item.productId === catalog.products[4]!.id) : undefined;
    if (stalled && day >= 36 && day <= 52 && day % 4 === 0) organic.push(stalled, stalled);
    for (const [index, perDay] of ORGANIC_PER_DAY) {
      const owed = (organicCarry.get(index) ?? 0) + perDay;
      for (let n = 0; n < Math.floor(owed); n++) organic.push(variantsOf(index)[0]!);
      organicCarry.set(index, owed - Math.floor(owed));
    }
    for (const [n, item] of organic.entries()) {
      // Numbered apart from the ad-sold orders, so adding them does not change what happens to any of those.
      const sequence = 1_000_000 + organicSequence++;
      const price = priceOn(item, day);
      const orderId = id(`order:organic:${dateText}:${n}`);
      const processedAt = new Date(Math.min(startOfStoreDate(dateText, s.ianaTimezone).getTime() + 15 * 3600000 + n * 60000, now.getTime() - (n + 20) * 60000));
      orders.push({
        id: orderId,
        storeId: s.id,
        shopifyOrderId: `demo-order-organic-${dateText}-${n}`,
        name: `Demo #organic-${dateText}-${n}`,
        shopifyCreatedAt: processedAt,
        processedAt,
        currencyCode: s.currencyCode,
        currentTotalAmount: price,
        currentSubtotalAmount: price,
        currentTotalDiscountsAmount: 0,
        currentShippingAmount: 0,
        currentSubtotalLineItemsQuantity: 1,
        displayFinancialStatus: 'PAID',
        displayFulfillmentStatus: 'FULFILLED',
        customerOrderIndex: 1,
        sourceName: 'web',
        rawJson: { demo: true },
      });
      const cod = scenario === 'courier' && sequence % 10 < 7;
      gateways.push({ storeId: s.id, orderId, gatewayKey: cod ? DEMO_COD_GATEWAY_KEY : card.key, gatewayName: cod ? 'Cash on delivery' : card.name, amount: price });
      // Two in three were seen coming from a Google search or straight to the store. The pixel saw nothing before the others.
      if (sequence % 3 !== 0) {
        const search = sequence % 3 === 1;
        credits.push({
          storeId: s.id, orderId, version: 1, model: 'LAST_PAID_TOUCH', modelVersion: 1, lookbackDays: 7, reason: 'INITIAL', orderPlacedAt: processedAt, computedAt: processedAt,
          state: search ? 'ATTRIBUTED' : 'DIRECT_ONLY', channel: search ? 'ORGANIC_SEARCH' : 'DIRECT', provider: search ? 'GOOGLE' : null, paid: search ? false : null, basis: search ? 'REFERRER' : 'NO_EXTERNAL_EVIDENCE',
          touchCount: 1, winningIndex: 0, touches: [{ provider: search ? 'GOOGLE' : null, channel: search ? 'ORGANIC_SEARCH' : 'DIRECT' }], inputHash: createHash('sha256').update(orderId).digest('hex'),
        });
      }
      if (scenario === 'courier') courierOrders.push({ orderId, name: `Demo #organic-${dateText}-${n}`, processedAt, price, productIndex: productIndexOf.get(item.productId) ?? 0, cod, sequence });
      lines.push({
        orderId,
        productId: item.productId,
        variantId: item.variantId,
        shopifyLineItemId: `demo-line-organic-${dateText}-${n}`,
        shopifyProductId: item.shopifyProductId,
        shopifyVariantId: item.shopifyVariantId,
        title: item.title,
        quantity: 1,
        currentQuantity: 1,
        originalUnitPrice: price,
        originalTotal: price,
        discountedTotal: price,
        discountedUnitPriceAfterAllDiscounts: price,
        totalDiscount: 0,
        discountAllocations: [],
      });
    }
    for (const [key, total] of aggregate) {
      metrics.push({
        ...total,
        accountId,
        metricKey: `demo:${key}:${dateText}`,
        date,
        currency: s.currencyCode,
        spend: round(total.spend),
        conversionValue: round(total.conversionValue),
        syncedAt: now,
      });
      native.push({
        advertiserDbId: accountId,
        campaignId: total.campaignId,
        adGroupId: total.groupId,
        level:
          total.level === 'ACCOUNT'
            ? 'ADVERTISER'
            : total.level === 'GROUP'
              ? 'ADGROUP'
              : 'CAMPAIGN',
        insightKey: `demo:${key}:${dateText}`,
        date,
        accountCurrency: s.currencyCode,
        spend: round(total.spend),
        impressions: total.impressions,
        clicks: total.clicks,
        conversions: total.conversions,
        conversionValue: round(total.conversionValue),
        syncedAt: now,
      });
    }
    const funnel = (purchases: number) => ({
      sessionCount: purchases * 35,
      pageViewCount: purchases * 55,
      productViewCount: purchases * 40,
      productViewSessionCount: purchases * 27,
      addToCartCount: purchases * 6,
      addToCartSessionCount: purchases * 5,
      cartViewCount: purchases * 5,
      cartViewSessionCount: purchases * 4,
      cartViewCheckoutSessionCount: purchases * 2,
      cartViewPurchaseSessionCount: purchases,
      checkoutStartSessionCount: purchases * (day < 30 ? 4 : 2),
      checkoutCompletedSessionCount: purchases,
      linkedPurchaseSessionCount: purchases,
    });
    const storeFunnel = funnel(purchaseCount);
    if (day >= 1 && day <= CAMPAIGN_TRAFFIC_DAYS) {
      trafficDates.push(dateText);
      const t = campaignTrafficTotals(campaignTraffic);
      storeFunnel.sessionCount += t.sessions;
      storeFunnel.pageViewCount += t.sessions + t.productViews;
      storeFunnel.productViewCount += t.productViews;
      storeFunnel.productViewSessionCount += t.productViews;
      storeFunnel.addToCartCount += t.addToCarts;
      storeFunnel.addToCartSessionCount += t.addToCarts;
      storeFunnel.checkoutStartSessionCount += t.checkoutStarts;
      storeFunnel.checkoutCompletedSessionCount += t.checkoutCompletes;
    }
    behavior.push({
      storeId: s.id,
      bucketDate: date,
      dimension: 'STORE',
      dimensionKey: 'store',
      ...storeFunnel,
    });
    behavior.push({
      storeId: s.id,
      bucketDate: date,
      dimension: 'COLLECTION',
      dimensionKey: collection.id,
      collectionId: collection.id,
      collectionExternalId: collection.shopifyCollectionId,
      ...funnel(purchaseCount),
    });
    for (const p of catalog.products)
      behavior.push({
        storeId: s.id,
        bucketDate: date,
        dimension: 'PRODUCT',
        dimensionKey: p.id,
        productId: p.id,
        productExternalId: p.shopifyProductId,
        ...funnel(productPurchases.get(p.id) ?? 1),
      });
    attribution.push({
      storeId: s.id,
      bucketDate: date,
      dimension: 'SOURCE',
      dimensionKey: 'TIKTOK',
      source: 'TIKTOK',
      touchedSessionCount: purchaseCount * 25,
      linkedPurchaseSessionCount: purchaseCount,
      firstTouchPurchaseSessionCount: purchaseCount,
      lastTouchPurchaseSessionCount: purchaseCount,
      singleTouchPurchaseSessionCount: purchaseCount,
    });
  }
  async function batches<T>(data: T[], create: (batch: T[]) => Promise<unknown>) {
    for (let i = 0; i < data.length; i += 1000) {
      await create(data.slice(i, i + 1000));
      await setImmediate();
    }
  }
  await batches(metrics, (data) => client.advertisingDailyMetric.createMany({ data }));
  await batches(native, (data) => client.tikTokInsightDaily.createMany({ data }));
  // The balance covers about a day and a half at last week's pace, so the "days of spend left" warning has something to show (AHM-298).
  const weekAgo = new Date(now.getTime() - 8 * 86_400_000);
  const weekSpend = metrics.reduce((sum, m) => (m.level === 'ACCOUNT' && (m.date as Date) > weekAgo ? sum + Number(m.spend) : sum), 0);
  const balance = round((weekSpend / 7) * 1.5);
  await client.advertisingAccount.update({ where: { id: accountId }, data: { providerData: { balance } } });
  await client.tikTokAdvertiser.update({ where: { id: accountId }, data: { balance } });
  addDemoShippingAndDiscounts({ orders, lines, gateways, courierOrders, shippingCharge: Math.max(1, Math.round(flatShipping * 1.2)) });
  addDemoVat(orders, lines, { scenario, productIndexOf, now });
  await batches(orders, (data) => client.order.createMany({ data }));
  await batches(lines, (data) => client.orderLineItem.createMany({ data }));
  await batches(gateways, (data) => client.orderPaymentGateway.createMany({ data }));
  await seedDemoGateways(client, { storeId: s.id, scenario, currencyCode: s.currencyCode, averagePrice, now, id, orders, gateways });
  // The demo database has no triggers, so what they would have recorded is written here. On a real database the trigger has
  // already made the recording row while the variants were created, with today as its start.
  await client.variantPriceRecording.upsert({ where: { storeId: s.id }, create: { storeId: s.id, startedAt: start }, update: { startedAt: start } });
  const changedAt = new Date(startOfStoreDate(addDateDays(today, -PRICE_CHANGE_DAY), s.ianaTimezone).getTime() + 8 * 3600000);
  await client.variantPriceChange.createMany({
    data: variants
      .filter((item) => oldPriceOf(item) !== item.price)
      .map((item) => ({ id: id(`price-change:${item.variantId}`), storeId: s.id, variantId: item.variantId, oldPrice: oldPriceOf(item), newPrice: item.price, currency: s.currencyCode, changedAt, recordedAt: changedAt })),
  });
  const stories = await seedDemoProductStories(client, { storeId: s.id, scenario, currencyCode: s.currencyCode, timeZone: s.ianaTimezone, today, now, start, id, averagePrice, locationId: location.id, collectionId: collection.id, gateway: card });
  courierOrders.push(...stories.courierOrders, ...giftBox.courierOrders);
  if (scenario === 'courier') await seedDemoCourier(client, s, courierOrders, now, rulesFrom, id, flatShipping);
  // After the courier: a parcel it brought back has its answer already.
  await client.returnInspection.createMany({ data: stories.checked, skipDuplicates: true });
  await seedDemoReturns(client, { storeId: s.id, scenario, currencyCode: s.currencyCode, timeZone: s.ianaTimezone, today, id, gatewayKey: DEMO_BANK_GATEWAY_KEY, product: variants[3] ?? variants[0]! });
  await batches(credits, (data) => client.orderAttributionEvidence.createMany({ data }));
  await seedDemoSessions(client, s, sessionPurchases, now, id);
  await seedDemoCampaignTraffic(client, s, campaignTraffic, trafficDates, now, id);
  await seedDemoCustomersAndRegions(client, s.id);
  await seedDemoEventDelivery(client, { storeId: s.id, currencyCode: s.currencyCode, now, id });
  await batches(behavior, (data) => client.storefrontBehaviorDaily.createMany({ data }));
  await batches(attribution, (data) => client.storefrontAttributionDaily.createMany({ data }));
  await seedDemoVisits(client, {
    storeId: s.id,
    origin: `https://${s.myshopifyDomain}`,
    now,
    days: Array.from({ length: oldestDay + 1 }, (_, day) => ({ date: addDateDays(today, -day), startsAt: startOfStoreDate(addDateDays(today, -day), s.ianaTimezone), recent: day < 30 })),
    // The campaign without purchases loses its visitors on its landing page: its few visits are written above.
    campaigns: scenarios.map((story, c) => ({ externalId: `demo-campaign-${c}`, utm: demoUtm(story.name), brings: c < scenarios.length - 1 })),
    products: catalog.products.map((_product, index) => variantsOf(index)[0]!),
  });
  await client.pixelInstallation.create({
    data: {
      storeId: s.id,
      status: 'ACTIVE',
      collectorTokenHash: '0'.repeat(64),
      collectorTokenPrefix: 'DEMO',
      lastEventAt: now,
    },
  });
  await client.storefrontBehaviorRollupState.create({
    data: { storeId: s.id, lastRolledUpAt: now, rolledThroughMaterializedAt: now },
  });
  await client.storefrontAttributionRollupState.create({
    data: { storeId: s.id, lastRolledUpAt: now },
  });
}
