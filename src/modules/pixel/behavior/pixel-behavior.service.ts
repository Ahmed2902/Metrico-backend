import { AppError } from '../../../errors/app-error.js';
import { resolveAnalyticsWindows, dateWindow, storeDate } from '../../../lib/store-dates.js';
import { metricChanges } from '../../analytics-core/metrics/analytics.metrics.js';
import type { AnalyticsListQuery, AnalyticsRangeQuery } from '../../analytics-core/schema/analytics.schema.js';
import { PixelBehaviorRepository } from './pixel-behavior.repository.js';
import type { BehaviorDimension, DailyAccumulator} from './pixel-behavior.helpers.js';
import { DIRTY_SESSION_BATCH, MAX_DIRTY_STORES, SESSION_PAGE_SIZE, addCommonSession, addResolution, bucketDate, conversionDelay, durableLandingPage, landingHash, mergeSessionProducts, newAccumulator, purchasedProduct, quality, snapshot } from './pixel-behavior.helpers.js';

export class PixelBehaviorService {
  constructor(
    private readonly repository: PixelBehaviorRepository = new PixelBehaviorRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async rollupDirtyStores(storeLimit = 10) {
    const boundedStoreLimit = Math.min(Math.max(1, Math.trunc(storeLimit)), MAX_DIRTY_STORES);
    const storeIds = await this.repository.findDirtyStoreIds(boundedStoreLimit);
    let storesRolled = 0;
    let datesRebuilt = 0;
    let failed = 0;
    let hasMore = false;

    for (const storeId of storeIds) {
      try {
        await this.repository.withStoreRollupLock(storeId, async () => {
          const context = await this.repository.getStoreContext(storeId);
          if (!context) return;
          const dirty = await this.repository.findDirtySessions(storeId, DIRTY_SESSION_BATCH);
          if (dirty.length === 0) return;
          const acknowledgedAt = this.now();

          const dates = new Set<string>();
          for (const row of dirty) {
            dates.add(storeDate(row.startedAt, context.ianaTimezone));
            if (row.previousStartedAt) dates.add(storeDate(row.previousStartedAt, context.ianaTimezone));
          }

          for (const date of [...dates].sort()) {
            await this.rebuildStoreDate(storeId, context.ianaTimezone, date);
            datesRebuilt += 1;
          }
          await this.repository.acknowledgeSessions(storeId, dirty, acknowledgedAt);
          if (dirty.length === DIRTY_SESSION_BATCH) hasMore = true;
          const watermark = dirty.reduce(
            (latest, row) => (row.dirtyAt > latest ? row.dirtyAt : latest),
            dirty[0]!.dirtyAt,
          );
          await this.repository.advanceRollupState(storeId, watermark, this.now());
          storesRolled += 1;
        });
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message.slice(0, 1_000) : 'Behavior rollup failed';
        await this.repository.recordRollupError(storeId, message).catch(() => undefined);
      }
    }

    return { selectedStores: storeIds.length, storesRolled, datesRebuilt, failed, hasMore };
  }

  async rebuildStoreDate(storeId: string, timeZone: string, date: string) {
    const window = dateWindow(date, date, timeZone);
    const day = bucketDate(date);
    const aggregates = new Map<string, DailyAccumulator>();
    let skip = 0;

    while (true) {
      const sessions = await this.repository.findSessionsForWindow(
        storeId,
        window.instantFrom,
        window.instantTo,
        skip,
        SESSION_PAGE_SIZE,
      );
      if (sessions.length === 0) break;
      const orderIds = [
        ...new Set(
          sessions
            .filter((session) => session.orderLinkStatus === 'LINKED' && session.orderId)
            .map((session) => session.orderId!),
        ),
      ];
      const validOrders = await this.repository.findValidOrders(storeId, orderIds);
      const orderMap = new Map(validOrders.map((order) => [order.id, order]));

      for (const session of sessions) {
        const order = session.orderId ? orderMap.get(session.orderId) ?? null : null;
        const validPurchase = Boolean(order);
        const delay = conversionDelay(session, validPurchase);

        const storeKey = 'STORE:store';
        const storeRow =
          aggregates.get(storeKey) ??
          newAccumulator({ storeId, bucketDate: day, dimension: 'STORE', dimensionKey: 'store' });
        addCommonSession(storeRow, session, validPurchase, delay);
        aggregates.set(storeKey, storeRow);

        if (session.landingPageUrl) {
          const durableUrl = durableLandingPage(session.landingPageUrl);
          if (durableUrl) {
            const hash = landingHash(durableUrl);
            const key = `LANDING_PAGE:${hash}`;
            const landingRow =
              aggregates.get(key) ??
              newAccumulator({
                storeId,
                bucketDate: day,
                dimension: 'LANDING_PAGE',
                dimensionKey: hash,
                landingPageHash: hash,
                landingPageUrl: durableUrl,
              });
            addCommonSession(landingRow, session, validPurchase, delay);
            aggregates.set(key, landingRow);
          }
        }

        for (const product of mergeSessionProducts(session.products)) {
          const key = `PRODUCT:${product.dimensionKey}`;
          const row =
            aggregates.get(key) ??
            newAccumulator({
              storeId,
              bucketDate: day,
              dimension: 'PRODUCT',
              dimensionKey: product.dimensionKey,
              productId: product.productId,
              variantId: product.variantId,
              productExternalId: product.productExternalId,
              variantExternalId: product.variantExternalId,
            });
          row.sessionCount += 1;
          row.productViewCount += product.viewCount;
          row.addToCartCount += product.addToCartCount;
          row.removeFromCartCount += product.removeFromCartCount;
          if (product.viewCount > 0) row.productViewSessionCount += 1;
          if (product.addToCartCount > 0) row.addToCartSessionCount += 1;
          if (session.checkoutStartedAt) row.checkoutStartSessionCount += 1;
          if (session.checkoutCompletedAt) row.checkoutCompletedSessionCount += 1;
          const productPurchased = purchasedProduct(product, order);
          if (productPurchased) row.linkedPurchaseSessionCount += 1;
          if (productPurchased && delay !== null) {
            row.conversionDelayMsTotal += BigInt(delay);
            row.conversionDelayCount += 1;
          }
          addResolution(row, product.resolutionStatus);
          aggregates.set(key, row);
        }

        for (const collection of session.collections) {
          const dimensionKey = collection.collectionId
            ? `collection:${collection.collectionId}`
            : `collection-external:${collection.shopifyCollectionExternalId}`;
          const key = `COLLECTION:${dimensionKey}`;
          const row =
            aggregates.get(key) ??
            newAccumulator({
              storeId,
              bucketDate: day,
              dimension: 'COLLECTION',
              dimensionKey,
              collectionId: collection.collectionId,
              collectionExternalId: collection.shopifyCollectionExternalId,
            });
          row.sessionCount += 1;
          row.collectionViewCount += collection.viewCount;
          if (collection.viewCount > 0) row.collectionViewSessionCount += 1;
          if (session.checkoutStartedAt) row.checkoutStartSessionCount += 1;
          if (session.checkoutCompletedAt) row.checkoutCompletedSessionCount += 1;
          if (validPurchase) row.linkedPurchaseSessionCount += 1;
          if (delay !== null) {
            row.conversionDelayMsTotal += BigInt(delay);
            row.conversionDelayCount += 1;
          }
          addResolution(row, collection.resolutionStatus);
          aggregates.set(key, row);
        }
      }

      skip += sessions.length;
      if (sessions.length < SESSION_PAGE_SIZE) break;
    }

    await this.repository.replaceDailyRows(storeId, day, [...aggregates.values()]);
    return { date, rows: aggregates.size };
  }

  async overview(storeId: string, query: AnalyticsRangeQuery, now = this.now()) {
    const context = await this.repository.getStoreContext(storeId);
    if (!context) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows(query, context.ianaTimezone, now);
    const [current, comparison] = await Promise.all([
      this.repository.aggregateStore(
        storeId,
        bucketDate(windows.current.fromDate),
        bucketDate(windows.current.toDate),
      ),
      this.repository.aggregateStore(
        storeId,
        bucketDate(windows.comparison.fromDate),
        bucketDate(windows.comparison.toDate),
      ),
    ]);
    const currentMetrics = snapshot(current._sum as Record<string, number | bigint | null>);
    const comparisonMetrics = snapshot(comparison._sum as Record<string, number | bigint | null>);
    return {
      window: windows,
      current: currentMetrics,
      comparison: comparisonMetrics,
      change: metricChanges(currentMetrics, comparisonMetrics),
      dataQuality: quality(context),
      methodology: {
        source: 'STRIDE_FIRST_PARTY_BEHAVIOR_PLUS_SHOPIFY_LINKED_ORDERS',
        sessionCohort: 'Metrics are assigned to the store-local date on which the session started.',
        purchaseTruth:
          'linkedPurchaseSessions counts non-test, non-cancelled Shopify orders linked by exact Shopify order identity.',
        cartViewFunnel:
          'Cart-view conversion rates use overlapping sessions only: the numerator must contain both a cart view and the downstream checkout/purchase outcome.',
        interpretation: 'Observed first-party behavior; no causal attribution is implied.',
      },
    };
  }

  products(storeId: string, query: AnalyticsListQuery, now = this.now()) {
    return this.listDimension(storeId, 'PRODUCT', query, now);
  }

  collections(storeId: string, query: AnalyticsListQuery, now = this.now()) {
    return this.listDimension(storeId, 'COLLECTION', query, now);
  }

  landingPages(storeId: string, query: AnalyticsListQuery, now = this.now()) {
    return this.listDimension(storeId, 'LANDING_PAGE', query, now);
  }

  private async listDimension(
    storeId: string,
    dimension: BehaviorDimension,
    query: AnalyticsListQuery,
    now: Date,
  ) {
    const context = await this.repository.getStoreContext(storeId);
    if (!context) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows(query, context.ianaTimezone, now);
    const currentRows = await this.repository.groupDimension(
      storeId,
      dimension,
      bucketDate(windows.current.fromDate),
      bucketDate(windows.current.toDate),
      query.page,
      query.limit,
    );
    const keys = currentRows.map((row) => row.dimensionKey);
    const [comparisonRows, total, metadata] = await Promise.all([
      this.repository.groupDimensionKeys(
        storeId,
        dimension,
        keys,
        bucketDate(windows.comparison.fromDate),
        bucketDate(windows.comparison.toDate),
      ),
      this.repository.countDimensionKeys(
        storeId,
        dimension,
        bucketDate(windows.current.fromDate),
        bucketDate(windows.current.toDate),
      ),
      this.repository.findDimensionMetadata(storeId, dimension, keys),
    ]);
    const comparisonMap = new Map(comparisonRows.map((row) => [row.dimensionKey, row]));
    const metadataMap = new Map(metadata.map((row) => [row.dimensionKey, row]));
    const productIds = metadata.flatMap((row) => (row.productId ? [row.productId] : []));
    const collectionIds = metadata.flatMap((row) => (row.collectionId ? [row.collectionId] : []));
    const [products, collections] = await Promise.all([
      this.repository.findProductsForDisplay(storeId, [...new Set(productIds)]),
      this.repository.findCollectionsForDisplay(storeId, [...new Set(collectionIds)]),
    ]);
    const productMap = new Map(products.map((row) => [row.id, row]));
    const collectionMap = new Map(collections.map((row) => [row.id, row]));

    const items = currentRows.map((row) => {
      const meta = metadataMap.get(row.dimensionKey) ?? null;
      const current = snapshot(row._sum as Record<string, number | bigint | null>);
      const comparisonRow = comparisonMap.get(row.dimensionKey);
      const comparison = snapshot(
        comparisonRow?._sum as Record<string, number | bigint | null> | undefined,
      );
      return {
        dimensionKey: row.dimensionKey,
        product: meta?.productId ? productMap.get(meta.productId) ?? null : null,
        collection: meta?.collectionId ? collectionMap.get(meta.collectionId) ?? null : null,
        productExternalId: meta?.productExternalId ?? null,
        variantExternalId: meta?.variantExternalId ?? null,
        collectionExternalId: meta?.collectionExternalId ?? null,
        landingPageUrl: meta?.landingPageUrl ?? null,
        current,
        comparison,
        change: metricChanges(current, comparison),
      };
    });

    return {
      window: windows,
      dimension,
      items,
      pagination: { page: query.page, limit: query.limit, total },
      dataQuality: quality(context),
      methodology: {
        source: 'STRIDE_FIRST_PARTY_BEHAVIOR_PLUS_SHOPIFY_LINKED_ORDERS',
        sessionCohort: 'Metrics are assigned to the store-local date on which the session started.',
        purchaseTruth: 'Purchase metrics require an exact link to a non-test, non-cancelled Shopify order.',
        collectionInterpretation:
          dimension === 'COLLECTION'
            ? 'A collection purchase is downstream same-session purchase evidence, not causal collection attribution.'
            : null,
        landingPagePrivacy:
          dimension === 'LANDING_PAGE'
            ? 'Durable landing-page dimensions retain only normalized Shopify route shapes; arbitrary path segments are redacted.'
            : null,
        interpretation: 'Observed first-party behavior; no causal attribution is implied.',
      },
    };
  }
}

export const pixelBehaviorService = new PixelBehaviorService();
