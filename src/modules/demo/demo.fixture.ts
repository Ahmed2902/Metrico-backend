import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays, startOfStoreDate, storeDate } from '../intelligence/intelligence.dates.js';
import { DEMO_HISTORY_DAYS } from './demo.config.js';
import { seedDemoSessions, type DemoSessionPurchase } from './demo.sessions.js';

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
export async function seedDemo(client: PrismaClient, catalog: DemoCatalog, now = new Date()) {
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
    },
  });
  const tt = await client.adConnection.create({
    data: {
      id: id('tiktok'),
      storeId: s.id,
      provider: 'TIKTOK',
      accessTokenCiphertext: 'DEMO_NO_CREDENTIALS',
      apiVersion: 'demo',
      selectedAccountIds: ['demo-tiktok-advertiser'],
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
        totalInventory: index === Math.min(2, catalog.products.length - 1) ? 1 : 40,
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
          inventoryQuantity: index === Math.min(2, catalog.products.length - 1) ? 1 : 40,
        },
      });
      await client.variantCost.create({
        data: {
          variantId: v.id,
          amount: round(price * (index === 3 ? 0.83 : 0.35)),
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
          available: index === Math.min(2, catalog.products.length - 1) ? 1 : 40,
          onHand: index === Math.min(2, catalog.products.length - 1) ? 1 : 40,
          lastReconciledAt: now,
        },
      });
    }
  }
  const dailyBudget = round(
    (variants.reduce((sum, item) => sum + item.price, 0) / variants.length) * 0.5,
  );
  const lowStockVariants = variants.filter(
    (item) => item.productId === catalog.products[Math.min(2, catalog.products.length - 1)]!.id,
  );
  const scenarios = [
    'Prospecting · Best sellers',
    'Retargeting · Creative fatigue',
    'Catalog · Low stock',
  ];
  const adRows: Array<{
    id: string;
    campaignId: string;
    groupId: string;
    scenario: number;
    product: (typeof variants)[number];
  }> = [];
  for (let c = 0; c < scenarios.length; c++) {
    const campaignId = id(`campaign:${c}`);
    const name = `Demo · ${scenarios[c]}`;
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
        const candidates = c === 2 ? lowStockVariants : variants;
        const product = candidates[(c * 2 + g + a) % candidates.length]!;
        const adId = id(`ad:${c}:${g}:${a}`);
        const adName = `Demo · ${product.title} · ${a === 0 ? 'Product story' : 'Customer review'}`;
        const landingPageUrl = `https://${s.myshopifyDomain}/products/${catalog.products.find((p) => p.id === product.productId)?.handle ?? ''}?variant=${product.shopifyVariantId.split('/').at(-1)}`;
        const evidence = {
          demo: true,
          shopifyProductId: product.shopifyProductId,
          shopifyVariantId: product.shopifyVariantId,
        };
        await client.advertisingAd.create({
          data: {
            id: adId,
            accountId,
            campaignId,
            groupId,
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
        adRows.push({ id: adId, campaignId, groupId, scenario: c, product });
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
      const wave = 1 + Math.sin((oldestDay - day) * 0.71 + i) * 0.12;
      const roas =
        ad.scenario === 0
          ? recent
            ? 4.2
            : 2.8
          : ad.scenario === 1
            ? recent
              ? 0.85
              : 3.4
            : ad.scenario === 2
              ? 3.6
              : 0.65;
      const selectedForSale = day % 2 === 0 && i === Math.floor(day / 2) % adRows.length;
      const conversions = selectedForSale && day % 6 !== 0 ? 1 : 0;
      const conversionValue = round(ad.product.price * conversions);
      const spend = round((conversionValue || ad.product.price * 0.025) / roas);
      const impressions = BigInt(Math.round(200 * wave * (ad.scenario === 1 && recent ? 1.35 : 1)));
      const clicks = BigInt(
        Math.round(Number(impressions) * (ad.scenario === 1 && recent ? 0.006 : 0.018)),
      );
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
        frequency: ad.scenario === 1 && recent ? 4.8 : 1.6,
        syncedAt: now,
      };
      metrics.push({ ...row, metricKey: `demo:${ad.id}:${dateText}`, level: 'AD' });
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
      // Separate simulated commerce evidence includes organic sales; never reuse provider totals as revenue.
      const sales = selectedForSale ? 1 : 0;
      for (let n = 0; n < sales; n++) {
        const orderId = id(`order:${dateText}:${i}:${n}`);
        const processedAt = new Date(
          startOfStoreDate(dateText, s.ianaTimezone).getTime() +
            12 * 3600000 +
            i * 60000 +
            n * 1000,
        );
        orders.push({
          id: orderId,
          storeId: s.id,
          shopifyOrderId: `demo-order-${dateText}-${i}-${n}`,
          name: `Demo #${dateText}-${i}-${n}`,
          shopifyCreatedAt: processedAt,
          processedAt,
          currencyCode: s.currencyCode,
          currentTotalAmount: ad.product.price,
          currentSubtotalAmount: ad.product.price,
          currentTotalDiscountsAmount: 0,
          currentSubtotalLineItemsQuantity: 1,
          displayFinancialStatus: 'PAID',
          displayFulfillmentStatus: 'FULFILLED',
          customerOrderIndex: day % 6 === 0 ? 2 : 1,
          sourceName: 'web',
          rawJson: { demo: true },
        });
        sessionPurchases.push({
          key: `${dateText}:${i}:${n}`,
          recent,
          orderId,
          shopifyOrderId: `demo-order-${dateText}-${i}-${n}`,
          processedAt,
          product: {
            ...ad.product,
            handle: catalog.products.find((product) => product.id === ad.product.productId)?.handle ?? null,
          },
        });
        lines.push({
          orderId,
          productId: ad.product.productId,
          variantId: ad.product.variantId,
          shopifyLineItemId: `demo-line-${i}-${n}`,
          shopifyProductId: ad.product.shopifyProductId,
          shopifyVariantId: ad.product.shopifyVariantId,
          title: ad.product.title,
          quantity: 1,
          currentQuantity: 1,
          originalUnitPrice: ad.product.price,
          originalTotal: ad.product.price,
          discountedTotal: ad.product.price,
          discountedUnitPriceAfterAllDiscounts: ad.product.price,
          totalDiscount: 0,
        });
      }
      purchaseCount += sales;
      productPurchases.set(
        ad.product.productId,
        (productPurchases.get(ad.product.productId) ?? 0) + sales,
      );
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
    behavior.push({
      storeId: s.id,
      bucketDate: date,
      dimension: 'STORE',
      dimensionKey: 'store',
      ...funnel(purchaseCount),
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
    for (let i = 0; i < data.length; i += 25) {
      await create(data.slice(i, i + 25));
      await setImmediate();
    }
  }
  await batches(metrics, (data) => client.advertisingDailyMetric.createMany({ data }));
  await batches(native, (data) => client.tikTokInsightDaily.createMany({ data }));
  await batches(orders, (data) => client.order.createMany({ data }));
  await batches(lines, (data) => client.orderLineItem.createMany({ data }));
  await seedDemoSessions(client, s, sessionPurchases, now, id);
  await batches(behavior, (data) => client.storefrontBehaviorDaily.createMany({ data }));
  await batches(attribution, (data) => client.storefrontAttributionDaily.createMany({ data }));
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

