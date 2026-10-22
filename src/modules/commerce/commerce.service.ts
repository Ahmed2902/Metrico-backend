import { isDemoData } from '../../lib/data-mode.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../errors/app-error.js';
import { addDateDays, startOfStoreDate, storeDate } from '../intelligence/intelligence.dates.js';
import {
  analyzeCommerce,
  type CommerceOrder,
  type CommerceVariant,
  type CommerceSnapshot,
} from './commerce.engine.js';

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

const ORDER_LIMIT = 50_000;
const VARIANT_LIMIT = 20_000;
const BATCH = 500;
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const number = (value: unknown) =>
  value === null || value === undefined
    ? null
    : Number.isFinite(Number(value))
      ? Number(value)
      : null;

export class CommerceService {
  private ranges = new Map<string, { snapshot: CommerceSnapshot; expiresAt: number }>();
  private pending = new Map<string, Promise<CommerceSnapshot>>();

  async context(storeId: string) {
    const store = await prisma.store.findUnique({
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
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  async read(storeId: string, days = 7, fresh = false) {
    const stored = await prisma.commerceEvaluation.findUnique({
      where: { storeId_days: { storeId, days } },
    });
    if (!fresh && stored?.snapshot && stored.nextRefreshAt > new Date())
      return stored.snapshot as unknown as CommerceSnapshot;
    const key = `${isDemoData() ? 'demo' : 'live'}:${storeId}:${days}`;
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= 20)
      throw new AppError('Analysis is busy. Please retry shortly.', 503, 'COMMERCE_BUSY');
    const work = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const state = await prisma.commerceEvaluation.upsert({
          where: { storeId_days: { storeId, days } },
          create: { storeId, days },
          update: {},
        });
        const snapshot = await this.evaluate(storeId, days);
        const saved = await prisma.commerceEvaluation.updateMany({
          where: { storeId, days, generation: state.generation },
          data: {
            snapshot: asJson(snapshot),
            claimedAt: null,
            nextRefreshAt: new Date(Date.now() + 15 * 60_000),
          },
        });
        if (saved.count) return snapshot;
      }
      throw new AppError(
        'Shopify data changed during evaluation. Please retry shortly.',
        503,
        'COMMERCE_DATA_CHANGED',
      );
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  async evaluate(
    storeId: string,
    days: number,
    now = new Date(),
    range?: { from: string; to: string },
  ): Promise<CommerceSnapshot> {
    const store = await this.context(storeId);
    const today = storeDate(now, store.ianaTimezone);
    const comparisonFrom = range ? addDateDays(range.from, -days) : addDateDays(today, -90);
    const from = startOfStoreDate(
      comparisonFrom < addDateDays(today, -90) ? comparisonFrom : addDateDays(today, -90),
      store.ianaTimezone,
    );
    const hasAllOrders = store.shopifyConnection?.scopes.includes('read_all_orders') ?? false;
    const historyFrom = hasAllOrders ? addDateDays(today, -90) : addDateDays(today, -60);
    const history = store.shopifyConnection
      ? await prisma.syncRun.findFirst({
          where: {
            shopifyConnectionId: store.shopifyConnection.id,
            resourceType: 'OrdersRefunds',
            mode: 'INITIAL',
            status: 'SUCCEEDED',
          },
          orderBy: { createdAt: 'desc' },
        })
      : null;
    const fallbackHistory =
      !history && store.shopifyConnection
        ? await prisma.syncRun.findFirst({
            where: {
              shopifyConnectionId: store.shopifyConnection.id,
              resourceType: 'OrdersRefunds',
              status: 'SUCCEEDED',
            },
            orderBy: { createdAt: 'desc' },
          })
        : null;
    let complete =
      store.shopifyConnection?.status === 'ACTIVE' && Boolean(history ?? fallbackHistory);
    let reason: string | null = complete
      ? null
      : 'The initial Shopify order and refund synchronization has not completed.';
    const limitations: string[] = [];
    if (!hasAllOrders)
      limitations.push(
        'Only the standard Shopify order access window is available; mature 90-day refund comparisons are unavailable.',
      );
    if (
      !store.shopifyConnection?.lastSyncedAt ||
      now.getTime() - store.shopifyConnection.lastSyncedAt.getTime() > 48 * 3_600_000
    ) {
      complete = false;
      reason = 'Shopify synchronization is stale. Check the connection and retry synchronization.';
    }
    if (range && comparisonFrom < historyFrom) {
      complete = false;
      reason = 'The selected comparison begins before the available synchronized order history.';
    }
    const orders: CommerceOrder[] = [];
    let cursor: string | undefined;
    let invalidLines = 0;
    while (orders.length <= ORDER_LIMIT) {
      const batch = await prisma.order.findMany({
        where: {
          storeId,
          isTest: false,
          cancelledAt: null,
          currencyCode: store.currencyCode,
          OR: [
            { processedAt: { gte: from } },
            { processedAt: null, shopifyCreatedAt: { gte: from } },
            {
              refunds: {
                some: { OR: [{ processedAt: { gte: from } }, { shopifyCreatedAt: { gte: from } }] },
              },
            },
          ],
        },
        take: BATCH,
        orderBy: { id: 'asc' },
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
          id: true,
          processedAt: true,
          shopifyCreatedAt: true,
          displayFinancialStatus: true,
          lineItems: {
            select: {
              productId: true,
              variantId: true,
              title: true,
              quantity: true,
              currentQuantity: true,
              originalTotal: true,
              originalUnitPrice: true,
              totalDiscount: true,
              discountAllocations: true,
              refundLines: {
                select: {
                  quantity: true,
                  subtotal: true,
                  refund: {
                    select: { processedAt: true, shopifyCreatedAt: true, currencyCode: true },
                  },
                },
              },
            },
          },
        },
      });
      for (const order of batch)
        orders.push({
          id: order.id,
          date: order.processedAt ?? order.shopifyCreatedAt,
          paid: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(
            order.displayFinancialStatus ?? '',
          ),
          lines: order.lineItems.map((line) => {
            if (line.refundLines.some((r) => r.quantity > 0 && r.subtotal === null)) invalidLines++;
            const allRefunded = line.refundLines.reduce((sum, r) => sum + r.quantity, 0);
            const removed = Math.max(0, line.quantity - line.currentQuantity - allRefunded);
            const quantity = Math.max(0, line.quantity - removed);
            const grossOriginal =
              number(line.originalTotal) ?? (number(line.originalUnitPrice) ?? 0) * line.quantity;
            if (line.originalTotal === null && line.originalUnitPrice === null) invalidLines++;
            const allocations = Array.isArray(line.discountAllocations)
              ? line.discountAllocations
              : [];
            const allocated = allocations.reduce<number>((sum, raw) => {
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return sum;
              const money = raw.allocatedAmountSet;
              if (!money || typeof money !== 'object' || Array.isArray(money)) return sum;
              const shop = money.shopMoney;
              return (
                sum +
                (shop && typeof shop === 'object' && !Array.isArray(shop)
                  ? (number(shop.amount) ?? 0)
                  : 0)
              );
            }, 0);
            const retainedFraction = line.quantity > 0 ? quantity / line.quantity : 0;
            return {
              productId: line.productId,
              variantId: line.variantId,
              title: line.title,
              quantity,
              gross: grossOriginal * retainedFraction,
              discount:
                (allocations.length > 0 ? allocated : (number(line.totalDiscount) ?? 0)) *
                retainedFraction,
              refunds: line.refundLines
                .filter(
                  (r) => !r.refund.currencyCode || r.refund.currencyCode === store.currencyCode,
                )
                .map((r) => ({
                  date: r.refund.processedAt ?? r.refund.shopifyCreatedAt ?? now,
                  units: r.quantity,
                  amount: number(r.subtotal) ?? 0,
                }))
                .filter((r) => r.date < now),
            };
          }),
        });
      if (batch.length < BATCH) break;
      cursor = batch.at(-1)!.id;
    }
    if (orders.length > ORDER_LIMIT) {
      complete = false;
      reason =
        'This evaluation reached the order safety limit; findings are withheld until a complete evaluation is available.';
    }
    if (invalidLines) {
      complete = false;
      reason = `${invalidLines} order lines lack prices or refund amounts needed to reconcile product sales.`;
    }
    const variants: CommerceVariant[] = [];
    cursor = undefined;
    while (variants.length <= VARIANT_LIMIT) {
      const nextCursor: string | undefined = cursor;
      const rows: Prisma.ProductVariantGetPayload<{ select: typeof variantSelect }>[] =
        await prisma.productVariant.findMany({
          where: { storeId, deletedAt: null },
          take: BATCH,
          orderBy: { id: 'asc' },
          ...(nextCursor ? { cursor: { id: nextCursor }, skip: 1 } : {}),
          select: variantSelect,
        });
      // Coverage uses actual ingestion timestamps. Source updatedAt may predate installation.
      const inventoryIds = rows.flatMap((r) =>
        r.inventoryItem && !r.inventoryItem.deletedAt ? [r.inventoryItem.id] : [],
      );
      const observations = inventoryIds.length
        ? await prisma.inventorySnapshot.findMany({
            where: {
              inventoryItemId: { in: inventoryIds },
              createdAt: { gte: startOfStoreDate(addDateDays(today, -29), store.ianaTimezone) },
              location: { isActive: true, deletedAt: null, fulfillsOnlineOrders: true },
            },
            select: { inventoryItemId: true, locationId: true, available: true, createdAt: true },
            orderBy: { createdAt: 'asc' },
            take: 100_001,
          })
        : [];
      if (observations.length > 100_000)
        limitations.push(
          'Inventory history sampling reached its safety limit; slow-stock signals are withheld for affected batches.',
        );
      const historyMap = new Map<
        string,
        { days: Set<string>; inStock: Set<string>; since: Date }
      >();
      for (const s of observations) {
        const h = historyMap.get(s.inventoryItemId) ?? {
          days: new Set<string>(),
          inStock: new Set<string>(),
          since: s.createdAt,
        };
        const day = storeDate(s.createdAt, store.ianaTimezone);
        if (day >= today) continue;
        h.days.add(day);
        if (s.available > 0) h.inStock.add(day);
        historyMap.set(s.inventoryItemId, h);
      }
      for (const row of rows) {
        const inventoryItem = row.inventoryItem?.deletedAt ? null : row.inventoryItem;
        const levels =
          inventoryItem?.currentLevels.filter(
            (l) =>
              l.location.isActive &&
              !l.location.deletedAt &&
              l.location.fulfillsOnlineOrders === true,
          ) ?? [];
        const times = levels.map((l) => l.lastReconciledAt?.getTime() ?? 0);
        const h = inventoryItem ? historyMap.get(inventoryItem.id) : undefined;
        variants.push({
          id: row.id,
          productId: row.productId,
          title: row.title,
          productTitle: row.product.title,
          active: row.product.status === 'ACTIVE' && row.product.deletedAt === null,
          tracked: inventoryItem?.tracked ?? false,
          backorders: row.inventoryPolicy === 'CONTINUE',
          availableForSale: row.availableForSale,
          available: levels.length ? levels.reduce((sum, l) => sum + l.available, 0) : null,
          freshAt: times.length && Math.min(...times) > 0 ? new Date(Math.min(...times)) : null,
          observedSince: h?.since ?? null,
          historyDays: observations.length > 100_000 ? 0 : (h?.days.size ?? 0),
          inStockDays: h?.inStock.size ?? 0,
        });
      }
      if (rows.length < BATCH) break;
      cursor = rows.at(-1)!.id;
    }
    if (variants.length > VARIANT_LIMIT) {
      complete = false;
      reason = 'This evaluation reached the variant safety limit; findings are withheld.';
    }
    return analyzeCommerce({
      now,
      days,
      timezone: store.ianaTimezone,
      currency: store.currencyCode,
      orders,
      variants,
      complete,
      reason,
      historyFrom,
      limitations,
      range,
    });
  }

  async rangeFindings(storeId: string, from: string, to: string, fresh = false) {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    const context = await this.context(storeId);
    if (
      !Number.isFinite(days) ||
      days < 1 ||
      days > 365 ||
      to > storeDate(new Date(), context.ianaTimezone)
    )
      throw new AppError(
        'Choose valid dates, up to 365 days, ending today or earlier.',
        400,
        'INVALID_COMMERCE_RANGE',
      );
    const key = `${isDemoData() ? 'demo' : 'live'}:${storeId}:${from}:${to}`;
    const cached = this.ranges.get(key);
    let snapshot = !fresh && cached && cached.expiresAt > Date.now() ? cached.snapshot : undefined;
    if (!snapshot) {
      let work = this.pending.get(key);
      if (!work) {
        if (this.pending.size >= 20)
          throw new AppError('Analysis is busy. Please retry shortly.', 503, 'COMMERCE_BUSY');
        work = this.evaluate(storeId, days, new Date(), { from, to }).finally(() =>
          this.pending.delete(key),
        );
        this.pending.set(key, work);
      }
      snapshot = await work;
      if (this.ranges.size >= 100) this.ranges.delete(this.ranges.keys().next().value!);
      this.ranges.set(key, { snapshot, expiresAt: Date.now() + 60_000 });
    }
    return this.withFindingStates(storeId, snapshot);
  }

  async findings(storeId: string, days = 7) {
    const snapshot = await this.read(storeId, days);
    return this.withFindingStates(storeId, snapshot);
  }

  private async withFindingStates(storeId: string, snapshot: CommerceSnapshot) {
    const states = await prisma.recommendationLifecycle.findMany({
      where: { storeId, occurrenceKey: { startsWith: 'commerce:v1:' } },
      select: { occurrenceKey: true, state: true },
    });
    const stateMap = new Map(states.map((s) => [s.occurrenceKey, s.state]));
    return {
      ...snapshot,
      findings: snapshot.findings.map((f) => ({
        ...f,
        state: stateMap.get(`commerce:v1:${f.key}`) ?? 'OPEN',
      })),
    };
  }

  async updateFinding(
    storeId: string,
    key: string,
    state: 'OPEN' | 'REVIEWED' | 'DISMISSED' | 'RESOLVED',
  ) {
    const evaluations = [
      ...(await Promise.all([this.read(storeId, 7), this.read(storeId, 28)])),
      ...[...this.ranges.entries()]
        .filter(([key, value]) => key.startsWith(`${storeId}:`) && value.expiresAt > Date.now())
        .map(([, value]) => value.snapshot),
    ];
    if (!evaluations.some((s) => s.findings.some((f) => f.key === key)))
      throw new AppError('Finding not found in the current evaluation', 404, 'FINDING_NOT_FOUND');
    return prisma.recommendationLifecycle.upsert({
      where: { storeId_occurrenceKey: { storeId, occurrenceKey: `commerce:v1:${key}` } },
      create: { storeId, occurrenceKey: `commerce:v1:${key}`, state },
      update: {
        state,
        ...(state === 'REVIEWED'
          ? { reviewedAt: new Date() }
          : state === 'DISMISSED'
            ? { dismissedAt: new Date() }
            : state === 'RESOLVED'
              ? { resolvedAt: new Date() }
              : { reopenedAt: new Date() }),
      },
    });
  }

  async briefs(storeId: string) {
    return {
      items: await prisma.commerceBrief.findMany({
        where: { storeId },
        orderBy: { week: 'desc' },
        take: 12,
      }),
    };
  }

  async processDue() {
    const now = new Date();
    const stores = await prisma.store.findMany({
      where: {
        shopifyConnection: { status: 'ACTIVE' },
        OR: [
          { commerceEvaluations: { none: {} } },
          {
            commerceEvaluations: {
              some: {
                nextRefreshAt: { lte: now },
                OR: [
                  { claimedAt: null },
                  { claimedAt: { lt: new Date(now.getTime() - 10 * 60_000) } },
                ],
              },
            },
          },
        ],
      },
      select: { id: true, ianaTimezone: true },
      take: 2,
      orderBy: { id: 'asc' },
    });
    for (const store of stores) {
      for (const days of [7, 28]) {
        await prisma.commerceEvaluation.upsert({
          where: { storeId_days: { storeId: store.id, days } },
          create: { storeId: store.id, days },
          update: {},
        });
        const claim = await prisma.commerceEvaluation.updateMany({
          where: {
            storeId: store.id,
            days,
            nextRefreshAt: { lte: now },
            OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - 10 * 60_000) } }],
          },
          data: { claimedAt: now },
        });
        if (!claim.count) continue;
        try {
          await this.read(store.id, days, true);
        } catch (error) {
          await prisma.commerceEvaluation.updateMany({
            where: { storeId: store.id, days, claimedAt: now },
            data: { claimedAt: null, nextRefreshAt: new Date(Date.now() + 5 * 60_000) },
          });
          throw error;
        }
      }
      const today = storeDate(now, store.ianaTimezone);
      const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
      const week = addDateDays(today, -(weekday === 0 ? 6 : weekday - 1) - 7);
      const existing = await prisma.commerceBrief.findUnique({
        where: { storeId_week: { storeId: store.id, week } },
        select: { id: true },
      });
      if (!existing) {
        const asOf = startOfStoreDate(addDateDays(week, 7), store.ianaTimezone);
        const snapshot = await this.evaluate(store.id, 7, asOf);
        snapshot.generatedAt = new Date().toISOString();
        snapshot.methodology.push(
          'Historical sales reflect the latest synchronized order state. Current inventory is not backdated; later order edits cannot be reconstructed as of an earlier instant.',
        );
        if (snapshot.readiness.complete)
          await prisma.commerceBrief.upsert({
            where: { storeId_week: { storeId: store.id, week } },
            create: { storeId: store.id, week, snapshot: asJson(snapshot) },
            update: {},
          });
      }
    }
    return { stores: stores.length };
  }
}

export const commerceService = new CommerceService();
