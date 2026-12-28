import { prisma } from '../../../lib/prisma.js';
import { memoizeRequestRead } from '../../../lib/request-read-cache.js';
import { lineRuleOf } from '../../feature-flags/index.js';
import { lineTaxSelect, orderTaxSelect } from '../../shopify/index.js';
import { connectionFor } from '../../ad-connections/index.js';
import { readOrderSales, type OrderSalesInput } from './order-sales.read.repository.js';
import { selectedAccountIdsOf, selectedAccountsSelect } from '../../ad-connections/index.js';

interface MetaEvidenceFilter {
  campaignIds?: string[];
  adSetIds?: string[];
  adIds?: string[];
  creativeIds?: string[];
}

function demandDateWhere(from: Date, to: Date) {
  return {
    OR: [
      { processedAt: { gte: from, lte: to } },
      { processedAt: null, shopifyCreatedAt: { gte: from, lte: to } },
    ],
  };
}

export class AnalyticsRepository {
  async getStoreContext(storeId: string) {
    const store = await prisma.store.findUnique({
      where: { id: storeId },
      select: {
        id: true,
        currencyCode: true,
        ianaTimezone: true,
        inventoryIntelligenceMode: true,
        shopifyConnection: {
          select: {
            status: true,
            scopes: true,
            lastSyncedAt: true,
            syncRuns: {
              where: { resourceType: 'OrdersRefunds' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: {
                status: true,
                recordsRead: true,
                recordsWritten: true,
                finishedAt: true,
              },
            },
          },
        },
        adConnections: {
          where: { provider: 'META' },
          select: { provider: true, status: true, ...selectedAccountsSelect.META },
        },
      },
    });
    if (!store) return null;
    // The analytics workspace is Meta-scoped today: hand it Meta's view of the shared connection.
    const { adConnections, ...rest } = store;
    const meta = connectionFor({ adConnections }, 'META');
    return {
      ...rest,
      metaConnection: meta
        ? { status: meta.status, selectedAdAccountIds: selectedAccountIdsOf(meta) }
        : null,
    };
  }

  getLatestSuccessfulOrderHistorySync(storeId: string) {
    return prisma.syncRun.findFirst({
      where: {
        provider: 'SHOPIFY',
        resourceType: 'OrdersRefunds',
        status: 'SUCCEEDED',
        shopifyConnection: { is: { storeId } },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        status: true,
        recordsRead: true,
        recordsWritten: true,
        finishedAt: true,
      },
    });
  }

  getLatestMetaInsightSyncedAt(storeId: string, selectedAccountIds: string[]) {
    if (selectedAccountIds.length === 0) return Promise.resolve(null);
    return prisma.metaInsightDaily.findFirst({
      where: {
        level: 'AD',
        adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
      },
      orderBy: { syncedAt: 'desc' },
      select: { syncedAt: true },
    });
  }

  /** What the placed orders sold, for the average order value, sales and MER. */
  getOrderSales(input: OrderSalesInput) {
    return memoizeRequestRead(`analytics:order-sales:${JSON.stringify(input)}`, () => readOrderSales(input));
  }

  getOrders(storeId: string, from: Date, to: Date) {
    return prisma.order.findMany({
      where: {
        storeId,
        isTest: false,
        cancelledAt: null,
        ...demandDateWhere(from, to),
      },
      select: {
        id: true,
        shopifyCreatedAt: true,
        processedAt: true,
        currencyCode: true,
        currentSubtotalLineItemsQuantity: true,
        currentTotalAmount: true,
        currentTotalDiscountsAmount: true,
        customerOrderIndex: true,
        customerJourneyReady: true,
        refunds: {
          select: {
            totalRefunded: true,
            currencyCode: true,
          },
        },
      },
    });
  }

  /** Order lines with the store's line-rule switch on each, read once, so `lineSales` values them all the same way. */
  async getCommerceRows(storeId: string, from: Date, to: Date, productIds?: string[]) {
    const rule = await lineRuleOf(storeId);
    const rows = await prisma.orderLineItem.findMany({
      where: {
        ...(productIds ? { productId: { in: productIds } } : { productId: { not: null } }),
        order: {
          storeId,
          isTest: false,
          cancelledAt: null,
          ...demandDateWhere(from, to),
        },
      },
      select: {
        id: true,
        productId: true,
        variantId: true,
        quantity: true,
        currentQuantity: true,
        originalTotal: true,
        discountedTotal: true,
        // Only read by the rule behind the switch.
        totalDiscount: rule.discountNet,
        discountAllocations: rule.discountNet,
        ...lineTaxSelect(rule),
        order: {
          select: {
            id: true,
            shopifyCreatedAt: true,
            processedAt: true,
            currencyCode: true,
            ...orderTaxSelect(rule),
          },
        },
        product: {
          select: {
            id: true,
            shopifyProductId: true,
            title: true,
            productType: true,
            vendor: true,
            status: true,
          },
        },
        variant: {
          select: {
            id: true,
            shopifyVariantId: true,
            title: true,
            sku: true,
          },
        },
        refundLines: {
          select: {
            quantity: true,
            subtotal: true,
            tax: rule.withoutTax,
            restocked: true,
          },
        },
      },
    });
    return rows.map((row) => ({ ...row, ...rule }));
  }

  async getProductsPage(
    storeId: string,
    page: number,
    limit: number,
    filters?: { collectionId?: string; search?: string; status?: 'ACTIVE' | 'DRAFT' | 'ARCHIVED' },
  ) {
    const where = {
      storeId,
      deletedAt: null,
      ...(filters?.collectionId
        ? {
            collections: {
              some: {
                collectionId: filters.collectionId,
                collection: { storeId, deletedAt: null },
              },
            },
          }
        : {}),
      ...(filters?.status ? { status: filters.status } : {}),
      ...(filters?.search
        ? {
            OR: ['title', 'handle', 'vendor', 'productType'].map((field) => ({
              [field]: { contains: filters.search, mode: 'insensitive' as const },
            })),
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        orderBy: [{ status: 'asc' }, { title: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          shopifyProductId: true,
          title: true,
          handle: true,
          productType: true,
          vendor: true,
          status: true,
          tracksInventory: true,
          totalInventory: true,
        },
      }),
    ]);
    return { total, items };
  }

  getProduct(storeId: string, productId: string) {
    return prisma.product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
      select: {
        id: true,
        shopifyProductId: true,
        title: true,
        handle: true,
        productType: true,
        vendor: true,
        status: true,
        tags: true,
        tracksInventory: true,
        totalInventory: true,
        variants: {
          where: { deletedAt: null },
          orderBy: [{ position: 'asc' }, { title: 'asc' }],
          select: {
            id: true,
            shopifyVariantId: true,
            title: true,
            displayName: true,
            sku: true,
            price: true,
            compareAtPrice: true,
            availableForSale: true,
            inventoryQuantity: true,
          },
        },
        collections: {
          select: {
            collection: { select: { id: true, title: true, handle: true } },
          },
        },
      },
    });
  }

  getCollection(storeId: string, collectionId: string) {
    return prisma.collection.findFirst({
      where: { id: collectionId, storeId, deletedAt: null },
      select: {
        id: true,
        title: true,
        products: {
          where: { product: { storeId, deletedAt: null } },
          select: { productId: true },
        },
      },
    });
  }

  async getCollectionsPage(storeId: string, page: number, limit: number) {
    const where = { storeId, deletedAt: null };
    const [total, items] = await Promise.all([
      prisma.collection.count({ where }),
      prisma.collection.findMany({
        where,
        orderBy: { title: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          shopifyCollectionId: true,
          title: true,
          handle: true,
          imageUrl: true,
          products: { select: { productId: true } },
        },
      }),
    ]);
    return { total, items };
  }

  async getInventoryPage(storeId: string, page: number, limit: number) {
    const where = {
      storeId,
      deletedAt: null,
      variant: { deletedAt: null, product: { deletedAt: null } },
    };
    const [total, items] = await Promise.all([
      prisma.inventoryItem.count({ where }),
      prisma.inventoryItem.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          tracked: true,
          sku: true,
          variant: {
            select: {
              id: true,
              shopifyVariantId: true,
              title: true,
              displayName: true,
              productId: true,
              product: { select: { id: true, shopifyProductId: true, title: true, status: true } },
              // The newest stored stock forecast, while it is recent.
              forecastSnapshots: { where: { storeId, capturedAt: { gt: new Date(Date.now() - 3 * 86_400_000) } }, orderBy: { date: 'desc' }, take: 1, select: { unitsPerDay: true } },
            },
          },
          currentLevels: {
            where: { location: { deletedAt: null, isActive: true } },
            select: {
              available: true,
              incoming: true,
              committed: true,
              onHand: true,
              location: { select: { id: true, name: true } },
            },
          },
        },
      }),
    ]);
    return { total, items };
  }

  getVariantSalesRows(storeId: string, variantIds: string[], from: Date, to: Date) {
    if (variantIds.length === 0) return Promise.resolve([]);
    return prisma.orderLineItem.findMany({
      where: {
        variantId: { in: variantIds },
        order: {
          storeId,
          isTest: false,
          cancelledAt: null,
          ...demandDateWhere(from, to),
        },
      },
      select: {
        variantId: true,
        quantity: true,
        refundLines: { select: { quantity: true, restocked: true } },
      },
    });
  }

  getMetaRows(
    storeId: string,
    selectedAccountIds: string[],
    from: Date,
    to: Date,
    filter: MetaEvidenceFilter = {},
  ) {
    if (selectedAccountIds.length === 0) return Promise.resolve([]);
    return prisma.metaInsightDaily.findMany({
      where: {
        level: 'AD',
        date: { gte: from, lte: to },
        adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
        ...(filter.campaignIds ? { campaignId: { in: filter.campaignIds } } : {}),
        ...(filter.adSetIds ? { adSetId: { in: filter.adSetIds } } : {}),
        ...(filter.adIds ? { adId: { in: filter.adIds } } : {}),
        ...(filter.creativeIds ? { ad: { creativeId: { in: filter.creativeIds } } } : {}),
      },
      select: {
        date: true,
        accountCurrency: true,
        spend: true,
        impressions: true,
        clicks: true,
        frequency: true,
        objective: true,
        optimizationGoal: true,
        attributionSetting: true,
        syncedAt: true,
        campaign: {
          select: {
            id: true,
            metaCampaignId: true,
            name: true,
          },
        },
        adSet: {
          select: {
            id: true,
            metaAdSetId: true,
            name: true,
          },
        },
        ad: {
          select: {
            id: true,
            metaAdId: true,
            name: true,
            creative: {
              select: {
                id: true,
                metaCreativeId: true,
                name: true,
                title: true,
              },
            },
          },
        },
        actions: {
          where: {
            kind: { in: ['ACTION', 'ACTION_VALUE', 'PURCHASE_ROAS', 'WEBSITE_PURCHASE_ROAS'] },
          },
          select: { kind: true, actionType: true, actionDestination: true, value: true },
        },
      },
      orderBy: [{ date: 'asc' }, { adId: 'asc' }],
    });
  }

  async getCampaignsPage(
    storeId: string,
    selectedAccountIds: string[],
    page: number,
    limit: number,
  ) {
    const where = {
      deletedAt: null,
      adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
    };
    const [total, items] = await Promise.all([
      prisma.metaCampaign.count({ where }),
      prisma.metaCampaign.findMany({
        where,
        orderBy: [{ metaUpdatedAt: 'desc' }, { name: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          metaCampaignId: true,
          name: true,
          effectiveStatus: true,
          configuredStatus: true,
          objective: true,
          buyingType: true,
          bidStrategy: true,
          dailyBudgetMinor: true,
          lifetimeBudgetMinor: true,
          budgetRemainingMinor: true,
          startTime: true,
          stopTime: true,
        },
      }),
    ]);
    return { total, items };
  }

  getCampaign(storeId: string, selectedAccountIds: string[], campaignId: string) {
    return prisma.metaCampaign.findFirst({
      where: {
        id: campaignId,
        deletedAt: null,
        adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
      },
      select: {
        id: true,
        metaCampaignId: true,
        name: true,
        effectiveStatus: true,
        configuredStatus: true,
        objective: true,
        buyingType: true,
        bidStrategy: true,
        dailyBudgetMinor: true,
        lifetimeBudgetMinor: true,
        budgetRemainingMinor: true,
        startTime: true,
        stopTime: true,
      },
    });
  }

  async getAdSetsPage(storeId: string, selectedAccountIds: string[], page: number, limit: number) {
    const where = {
      deletedAt: null,
      adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
    };
    const [total, items] = await Promise.all([
      prisma.metaAdSet.count({ where }),
      prisma.metaAdSet.findMany({
        where,
        orderBy: [{ metaUpdatedAt: 'desc' }, { name: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          metaAdSetId: true,
          name: true,
          effectiveStatus: true,
          configuredStatus: true,
          optimizationGoal: true,
          billingEvent: true,
          bidStrategy: true,
          bidAmountMinor: true,
          dailyBudgetMinor: true,
          lifetimeBudgetMinor: true,
          budgetRemainingMinor: true,
          startTime: true,
          endTime: true,
          campaign: { select: { id: true, name: true, metaCampaignId: true } },
        },
      }),
    ]);
    return { total, items };
  }

  getAdSet(storeId: string, selectedAccountIds: string[], adSetId: string) {
    return prisma.metaAdSet.findFirst({
      where: {
        id: adSetId,
        deletedAt: null,
        adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
      },
      select: {
        id: true,
        metaAdSetId: true,
        name: true,
        effectiveStatus: true,
        configuredStatus: true,
        optimizationGoal: true,
        billingEvent: true,
        bidStrategy: true,
        bidAmountMinor: true,
        dailyBudgetMinor: true,
        lifetimeBudgetMinor: true,
        budgetRemainingMinor: true,
        targeting: true,
        attributionSpec: true,
        startTime: true,
        endTime: true,
        campaign: { select: { id: true, name: true, metaCampaignId: true } },
      },
    });
  }

  async getAdsPage(storeId: string, selectedAccountIds: string[], page: number, limit: number) {
    const where = {
      deletedAt: null,
      adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
    };
    const [total, items] = await Promise.all([
      prisma.metaAd.count({ where }),
      prisma.metaAd.findMany({
        where,
        orderBy: [{ metaUpdatedAt: 'desc' }, { name: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          metaAdId: true,
          name: true,
          effectiveStatus: true,
          configuredStatus: true,
          campaign: { select: { id: true, name: true, metaCampaignId: true } },
          adSet: { select: { id: true, name: true, metaAdSetId: true } },
          creative: {
            select: { id: true, metaCreativeId: true, name: true, title: true, thumbnailUrl: true },
          },
        },
      }),
    ]);
    return { total, items };
  }

  getAd(storeId: string, selectedAccountIds: string[], adId: string) {
    return prisma.metaAd.findFirst({
      where: {
        id: adId,
        deletedAt: null,
        adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
      },
      select: {
        id: true,
        metaAdId: true,
        name: true,
        effectiveStatus: true,
        configuredStatus: true,
        conversionDomain: true,
        targetScope: true,
        targetScopeConfidence: true,
        campaign: { select: { id: true, name: true, metaCampaignId: true } },
        adSet: { select: { id: true, name: true, metaAdSetId: true } },
        creative: {
          select: {
            id: true,
            metaCreativeId: true,
            name: true,
            title: true,
            body: true,
            callToActionType: true,
            imageUrl: true,
            thumbnailUrl: true,
            videoId: true,
            linkUrl: true,
            instagramPermalinkUrl: true,
          },
        },
      },
    });
  }

  async getCreativesPage(
    storeId: string,
    selectedAccountIds: string[],
    page: number,
    limit: number,
  ) {
    const where = {
      deletedAt: null,
      adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
    };
    const [total, items] = await Promise.all([
      prisma.metaCreative.count({ where }),
      prisma.metaCreative.findMany({
        where,
        orderBy: [{ metaUpdatedAt: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          metaCreativeId: true,
          name: true,
          title: true,
          body: true,
          callToActionType: true,
          imageUrl: true,
          thumbnailUrl: true,
          videoId: true,
          linkUrl: true,
        },
      }),
    ]);
    return { total, items };
  }

  getCreative(storeId: string, selectedAccountIds: string[], creativeId: string) {
    return prisma.metaCreative.findFirst({
      where: {
        id: creativeId,
        deletedAt: null,
        adAccount: { storeId, metaAccountId: { in: selectedAccountIds } },
      },
      select: {
        id: true,
        metaCreativeId: true,
        name: true,
        title: true,
        body: true,
        callToActionType: true,
        imageUrl: true,
        thumbnailUrl: true,
        videoId: true,
        linkUrl: true,
        instagramPermalinkUrl: true,
        urlTags: true,
      },
    });
  }
}
