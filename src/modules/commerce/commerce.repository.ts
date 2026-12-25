import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { lineTaxSelect, orderTaxSelect } from '../shopify/index.js';
import { lineRuleOf, type LineRule } from '../feature-flags/index.js';

const variantSelect = {
  id: true,
  productId: true,
  title: true,
  availableForSale: true,
  inventoryPolicy: true,
  product: { select: { title: true, status: true, deletedAt: true } },
  inventoryItem: {
    select: {
      id: true,
      tracked: true,
      deletedAt: true,
      currentLevels: {
        select: {
          available: true,
          lastReconciledAt: true,
          location: { select: { isActive: true, deletedAt: true, fulfillsOnlineOrders: true } },
        },
      },
    },
  },
} satisfies Prisma.ProductVariantSelect;

export type CommerceVariantRow = Prisma.ProductVariantGetPayload<{ select: typeof variantSelect }>;

const STALE_CLAIM_MS = 10 * 60_000;

export class CommerceRepository {
  findStoreContext(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: {
        id: true,
        name: true,
        currencyCode: true,
        ianaTimezone: true,
        myshopifyDomain: true,
        shopifyCreatedAt: true,
        shopifyConnection: { select: { id: true, status: true, scopes: true, lastSyncedAt: true } },
      },
    });
  }

  findEvaluation(storeId: string, days: number) {
    return prisma.commerceEvaluation.findUnique({ where: { storeId_days: { storeId, days } } });
  }

  ensureEvaluation(storeId: string, days: number) {
    return prisma.commerceEvaluation.upsert({
      where: { storeId_days: { storeId, days } },
      create: { storeId, days },
      update: {},
    });
  }

  /** Store a snapshot only if no newer generation superseded the one that was evaluated. */
  saveSnapshot(storeId: string, days: number, generation: number, snapshot: Prisma.InputJsonValue) {
    return prisma.commerceEvaluation.updateMany({
      where: { storeId, days, generation },
      data: {
        snapshot,
        claimedAt: null,
        nextRefreshAt: new Date('9999-01-01T00:00:00Z'),
      },
    });
  }

  findLatestOrdersSync(connectionId: string, initialOnly: boolean) {
    return prisma.syncRun.findFirst({
      where: {
        shopifyConnectionId: connectionId,
        resourceType: 'OrdersRefunds',
        ...(initialOnly ? { mode: 'INITIAL' as const } : {}),
        status: 'SUCCEEDED',
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Which line rule the evaluation uses (docs/ORDER_DISCOUNTS.md, docs/SALES_WITHOUT_TAX.md), read once so every page of orders follows the same one. */
  lineRule(storeId: string) {
    return lineRuleOf(storeId);
  }

  findOrderBatch(input: {
    storeId: string;
    currencyCode: string;
    from: Date;
    cursor?: string;
    take: number;
    rule: LineRule;
  }) {
    return prisma.order.findMany({
      where: {
        storeId: input.storeId,
        isTest: false,
        cancelledAt: null,
        currencyCode: input.currencyCode,
        OR: [
          { processedAt: { gte: input.from } },
          { processedAt: null, shopifyCreatedAt: { gte: input.from } },
          {
            refunds: {
              some: { OR: [{ processedAt: { gte: input.from } }, { shopifyCreatedAt: { gte: input.from } }] },
            },
          },
        ],
      },
      take: input.take,
      orderBy: { id: 'asc' },
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        processedAt: true,
        shopifyCreatedAt: true,
        currencyCode: true,
        displayFinancialStatus: true,
        ...orderTaxSelect(input.rule),
        lineItems: {
          select: {
            productId: true,
            variantId: true,
            title: true,
            quantity: true,
            currentQuantity: true,
            originalTotal: true,
            originalUnitPrice: true,
            discountedTotal: true,
            totalDiscount: true,
            discountAllocations: true,
            ...lineTaxSelect(input.rule),
            refundLines: {
              select: {
                quantity: true,
                subtotal: true,
                tax: input.rule.withoutTax,
                refund: {
                  select: { processedAt: true, shopifyCreatedAt: true, currencyCode: true },
                },
              },
            },
          },
        },
      },
    });
  }

  findVariantBatch(storeId: string, cursor: string | undefined, take: number): Promise<CommerceVariantRow[]> {
    return prisma.productVariant.findMany({
      where: { storeId, deletedAt: null },
      take,
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: variantSelect,
    });
  }

  /** One compact row per inventory item, aggregated in the database. */
  findInventoryObservations(input: {
    inventoryItemIds: string[];
    timezone: string;
    from: Date;
    to: Date;
  }) {
    return prisma.$queryRaw<
      {
        inventoryItemId: string;
        since: Date;
        historyDays: bigint;
        inStockDays: bigint;
      }[]
    >(Prisma.sql`
      SELECT s."inventoryItemId", MIN(s."createdAt") AS since,
        COUNT(DISTINCT (s."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${input.timezone})::date) AS "historyDays",
        COUNT(DISTINCT (s."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${input.timezone})::date)
          FILTER (WHERE s.available > 0) AS "inStockDays"
      FROM "InventorySnapshot" s JOIN "Location" l ON l.id = s."locationId"
      WHERE s."inventoryItemId" IN (${Prisma.join(input.inventoryItemIds.map((id) => Prisma.sql`${id}::uuid`))})
        AND s."createdAt" >= ${input.from}
        AND s."createdAt" < ${input.to}
        AND l."isActive" = true AND l."deletedAt" IS NULL AND l."fulfillsOnlineOrders" = true
      GROUP BY s."inventoryItemId"
    `);
  }

  findFindingStates(storeId: string) {
    return prisma.recommendationLifecycle.findMany({
      where: { storeId, occurrenceKey: { startsWith: 'commerce:v1:' } },
      select: { occurrenceKey: true, state: true },
    });
  }

  upsertFindingState(
    storeId: string,
    key: string,
    state: 'OPEN' | 'REVIEWED' | 'DISMISSED' | 'RESOLVED',
  ) {
    const now = new Date();
    return prisma.recommendationLifecycle.upsert({
      where: { storeId_occurrenceKey: { storeId, occurrenceKey: `commerce:v1:${key}` } },
      create: { storeId, occurrenceKey: `commerce:v1:${key}`, state },
      update: {
        state,
        ...(state === 'REVIEWED'
          ? { reviewedAt: now }
          : state === 'DISMISSED'
            ? { dismissedAt: now }
            : state === 'RESOLVED'
              ? { resolvedAt: now }
              : { reopenedAt: now }),
      },
    });
  }

  listBriefs(storeId: string) {
    return prisma.commerceBrief.findMany({ where: { storeId }, orderBy: { week: 'desc' }, take: 12 });
  }

  findDueStores(now: Date) {
    return prisma.store.findMany({
      where: {
        shopifyConnection: { status: 'ACTIVE' },
        OR: [
          { commerceEvaluations: { none: {} } },
          {
            commerceEvaluations: {
              some: {
                nextRefreshAt: { lte: now },
                OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
              },
            },
          },
        ],
      },
      select: { id: true, ianaTimezone: true },
      take: 2,
      orderBy: { id: 'asc' },
    });
  }

  claimEvaluation(storeId: string, days: number, now: Date) {
    return prisma.commerceEvaluation.updateMany({
      where: {
        storeId,
        days,
        nextRefreshAt: { lte: now },
        OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
      },
      data: { claimedAt: now },
    });
  }

  releaseClaim(storeId: string, days: number, claimedAt: Date) {
    return prisma.commerceEvaluation.updateMany({
      where: { storeId, days, claimedAt },
      data: { claimedAt: null, nextRefreshAt: new Date(Date.now() + 5 * 60_000) },
    });
  }

  briefExists(storeId: string, week: string) {
    return prisma.commerceBrief.findUnique({
      where: { storeId_week: { storeId, week } },
      select: { id: true },
    });
  }

  saveBrief(storeId: string, week: string, snapshot: Prisma.InputJsonValue) {
    return prisma.commerceBrief.upsert({
      where: { storeId_week: { storeId, week } },
      create: { storeId, week, snapshot },
      update: {},
    });
  }
}

export const commerceRepository = new CommerceRepository();
