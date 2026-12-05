import { AppError } from '../../../errors/app-error.js';
import { resolveAnalyticsWindows, addDateDays, dateWindow, storeDate } from '../../../lib/store-dates.js';
import { metricChanges } from '../../analytics-core/metrics/analytics.metrics.js';
import type { AnalyticsListQuery } from '../../analytics-core/schema/analytics.schema.js';
import { PixelAttributionRepository } from './pixel-attribution.repository.js';
import type { AttributionAccumulator, FlattenedTouch, JourneySession, PathAccumulator, TargetAccumulator, TargetType, TouchIdentity} from './pixel-attribution.helpers.js';
import { DIRTY_SESSION_BATCH, LOOKBACK_DAYS, MAPPING_SUGGESTION_MIN_SESSIONS, MAPPING_SUGGESTION_MIN_VIEW_RATE, MAX_DIRTY_STORES, MAX_PIXEL_ONLY_MAPPING_CONFIDENCE, SESSION_PAGE_SIZE, attributionSnapshot, bucketDate, collectionTargetKey, exactMetaIdentity, flattenJourney, hash, newAttributionRow, newPathRow, newTargetRow, numberValue, pathMetricValues, pathSnapshot, productPurchased, productTargetKey, quality, safeRate, sourceKey, sourcePath, uniqueIdentities, validPurchaseDelay } from './pixel-attribution.helpers.js';

export class PixelAttributionService {
  constructor(
    private readonly repository: PixelAttributionRepository = new PixelAttributionRepository(),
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

          const dirtyDates = new Set<string>();
          for (const row of dirty) {
            dirtyDates.add(storeDate(row.startedAt, context.ianaTimezone));
            if (row.previousStartedAt) dirtyDates.add(storeDate(row.previousStartedAt, context.ianaTimezone));
          }

          const visitors = [
            ...new Set(
              dirty.flatMap((row) => [
                ...row.visitorIds,
                ...(row.anonymousVisitorId ? [row.anonymousVisitorId] : []),
              ]),
            ),
          ];
          if (visitors.length > 0) {
            const startCandidates = dirty.flatMap((row) =>
              row.previousStartedAt ? [row.startedAt, row.previousStartedAt] : [row.startedAt],
            );
            const earliest = startCandidates.reduce(
              (value, candidate) => (candidate < value ? candidate : value),
              startCandidates[0]!,
            );
            const latest = startCandidates.reduce(
              (value, candidate) => (candidate > value ? candidate : value),
              startCandidates[0]!,
            );
            const through = new Date(latest.getTime() + LOOKBACK_DAYS * 86_400_000);
            const laterPurchases = await this.repository.findLaterPurchaseSessions(
              storeId,
              visitors,
              earliest,
              through,
            );
            for (const purchase of laterPurchases) {
              dirtyDates.add(storeDate(purchase.startedAt, context.ianaTimezone));
            }
          }

          for (const date of [...dirtyDates].sort()) {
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
        const message = error instanceof Error ? error.message.slice(0, 1_000) : 'Attribution rollup failed';
        await this.repository.recordRollupError(storeId, message).catch(() => undefined);
      }
    }

    return { selectedStores: storeIds.length, storesRolled, datesRebuilt, failed, hasMore };
  }

  async rebuildStoreDate(storeId: string, timeZone: string, date: string) {
    const window = dateWindow(date, date, timeZone);
    const day = bucketDate(date);
    const attribution = new Map<string, AttributionAccumulator>();
    const paths = new Map<string, PathAccumulator>();
    const targets = new Map<string, TargetAccumulator>();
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
        const sessionIdentities = uniqueIdentities(session.touches);

        for (const identity of sessionIdentities) {
          const dimension = identity.exactMeta ? 'META_AD' : 'SOURCE';
          const mapKey = `${dimension}:${identity.key}`;
          const row = attribution.get(mapKey) ?? newAttributionRow(storeId, day, identity, dimension);
          row.touchedSessionCount += 1;
          if (identity.exactMeta) row.exactMetaResolutionSessionCount += 1;
          attribution.set(mapKey, row);
        }

        const purchaseCutoff =
          validPurchase && session.checkoutCompletedAt ? session.checkoutCompletedAt : session.endedAt;
        const sessionPathTouches = session.touches.filter((touch) => touch.eventAt <= purchaseCutoff);
        const sessionPath = `SESSION:${sourcePath(sessionPathTouches)}`;
        const sessionPathKey = hash(sessionPath);
        const sessionPathRow = paths.get(sessionPathKey) ?? newPathRow(storeId, day, sessionPath);
        sessionPathRow.sessionCount += 1;
        if (validPurchase) sessionPathRow.linkedPurchaseSessionCount += 1;
        paths.set(sessionPathKey, sessionPathRow);

        let purchaseJourney: JourneySession[] = [];
        let flattened: FlattenedTouch[] = [];
        let journeyIdentities: TouchIdentity[] = [];
        const firstIdentityKeys = new Set<string>();
        const lastIdentityKeys = new Set<string>();
        const assistedIdentityKeys = new Set<string>();
        let delay: number | null = null;
        let crossSession = false;

        if (validPurchase) {
          if (session.anonymousVisitorId) {
            const fromDate = storeDate(session.startedAt, timeZone);
            const lookbackDate = addDateDays(fromDate, -LOOKBACK_DAYS);
            purchaseJourney = await this.repository.findVisitorJourneySessions(
              storeId,
              session.anonymousVisitorId,
              dateWindow(lookbackDate, lookbackDate, timeZone).instantFrom,
              purchaseCutoff,
            );
          }
          if (purchaseJourney.length === 0) {
            purchaseJourney = [
              {
                id: session.id,
                startedAt: session.startedAt,
                touches: session.touches.filter((touch) => touch.eventAt <= purchaseCutoff),
              },
            ];
          }
          flattened = flattenJourney(purchaseJourney).filter((touch) => touch.eventAt <= purchaseCutoff);
          journeyIdentities = uniqueIdentities(flattened);
          crossSession = new Set(flattened.map((touch) => touch.journeySessionId)).size > 1;
          delay = validPurchaseDelay(session, purchaseJourney);

          const firstTouch = flattened[0];
          const lastTouch = flattened.at(-1);
          if (firstTouch) {
            firstIdentityKeys.add(sourceKey(firstTouch.source));
            const firstMeta = exactMetaIdentity(firstTouch);
            if (firstMeta) firstIdentityKeys.add(firstMeta.key);
          }
          if (lastTouch) {
            lastIdentityKeys.add(sourceKey(lastTouch.source));
            const lastMeta = exactMetaIdentity(lastTouch);
            if (lastMeta) lastIdentityKeys.add(lastMeta.key);
          }
          for (const touch of flattened.slice(0, -1)) {
            assistedIdentityKeys.add(sourceKey(touch.source));
            const meta = exactMetaIdentity(touch);
            if (meta) assistedIdentityKeys.add(meta.key);
          }

          for (const identity of journeyIdentities) {
            const dimension = identity.exactMeta ? 'META_AD' : 'SOURCE';
            const mapKey = `${dimension}:${identity.key}`;
            const row = attribution.get(mapKey) ?? newAttributionRow(storeId, day, identity, dimension);
            row.linkedPurchaseSessionCount += 1;
            if (firstIdentityKeys.has(identity.key)) row.firstTouchPurchaseSessionCount += 1;
            if (lastIdentityKeys.has(identity.key)) row.lastTouchPurchaseSessionCount += 1;
            if (assistedIdentityKeys.has(identity.key)) row.assistedPurchaseSessionCount += 1;
            if (flattened.length === 1) row.singleTouchPurchaseSessionCount += 1;
            if (crossSession) row.crossSessionPurchaseCount += 1;
            if (delay !== null) {
              row.conversionDelayMsTotal += BigInt(delay);
              row.conversionDelayCount += 1;
            }
            attribution.set(mapKey, row);
          }

          const journeyPath = `JOURNEY:${sourcePath(flattened)}`;
          const journeyPathKey = hash(journeyPath);
          const journeyPathRow = paths.get(journeyPathKey) ?? newPathRow(storeId, day, journeyPath);
          journeyPathRow.linkedPurchaseSessionCount += 1;
          if (crossSession) journeyPathRow.crossSessionPurchaseCount += 1;
          if (delay !== null) {
            journeyPathRow.conversionDelayMsTotal += BigInt(delay);
            journeyPathRow.conversionDelayCount += 1;
          }
          paths.set(journeyPathKey, journeyPathRow);
        }

        const journeyIdentityKeys = new Set(journeyIdentities.map((identity) => identity.key));
        const exactAds = new Map<string, TouchIdentity>();
        for (const touch of session.touches) {
          const ad = exactMetaIdentity(touch);
          if (ad) exactAds.set(ad.key, ad);
        }

        for (const ad of exactAds.values()) {
          for (const product of session.products.filter((row) => row.resolutionStatus === 'EXACT')) {
            const targetKey = productTargetKey(product);
            const key = `${ad.metaAdId}:PRODUCT:${targetKey}`;
            const row =
              targets.get(key) ??
              newTargetRow({
                storeId,
                day,
                ad,
                targetType: 'PRODUCT',
                targetKey,
                productId: product.productId,
                productExternalId: product.shopifyProductExternalId,
                variantExternalId: product.shopifyVariantExternalId,
              });
            row.interactedSessionCount += 1;
            if (product.viewCount > 0) row.viewedSessionCount += 1;
            if (product.addToCartCount > 0) row.addToCartSessionCount += 1;
            const purchased = productPurchased(product, order) && journeyIdentityKeys.has(ad.key);
            if (purchased) {
              row.linkedPurchaseSessionCount += 1;
              if (firstIdentityKeys.has(ad.key)) row.firstTouchPurchaseSessionCount += 1;
              if (lastIdentityKeys.has(ad.key)) row.lastTouchPurchaseSessionCount += 1;
              if (assistedIdentityKeys.has(ad.key)) row.assistedPurchaseSessionCount += 1;
            }
            targets.set(key, row);
          }

          for (const collection of session.collections.filter((row) => row.resolutionStatus === 'EXACT')) {
            const targetKey = collectionTargetKey(collection);
            const key = `${ad.metaAdId}:COLLECTION:${targetKey}`;
            const row =
              targets.get(key) ??
              newTargetRow({
                storeId,
                day,
                ad,
                targetType: 'COLLECTION',
                targetKey,
                collectionId: collection.collectionId,
                collectionExternalId: collection.shopifyCollectionExternalId,
              });
            row.interactedSessionCount += 1;
            if (collection.viewCount > 0) row.viewedSessionCount += 1;
            if (validPurchase && journeyIdentityKeys.has(ad.key)) {
              row.linkedPurchaseSessionCount += 1;
              if (firstIdentityKeys.has(ad.key)) row.firstTouchPurchaseSessionCount += 1;
              if (lastIdentityKeys.has(ad.key)) row.lastTouchPurchaseSessionCount += 1;
              if (assistedIdentityKeys.has(ad.key)) row.assistedPurchaseSessionCount += 1;
            }
            targets.set(key, row);
          }
        }
      }

      skip += sessions.length;
      if (sessions.length < SESSION_PAGE_SIZE) break;
    }

    return this.repository.replaceDailyRows(
      storeId,
      day,
      [...attribution.values()],
      [...paths.values()],
      [...targets.values()],
    );
  }

  sources(storeId: string, query: AnalyticsListQuery, now = this.now()) {
    return this.listAttribution(storeId, 'SOURCE', query, now);
  }

  metaAds(storeId: string, query: AnalyticsListQuery, now = this.now()) {
    return this.listAttribution(storeId, 'META_AD', query, now);
  }

  async paths(storeId: string, query: AnalyticsListQuery, now = this.now()) {
    const context = await this.repository.getStoreContext(storeId);
    if (!context) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows(query, context.ianaTimezone, now);
    const currentRows = await this.repository.groupPaths(
      storeId,
      bucketDate(windows.current.fromDate),
      bucketDate(windows.current.toDate),
      query.page,
      query.limit,
    );
    const hashes = currentRows.map((row) => row.pathHash);
    const [comparisonRows, total] = await Promise.all([
      this.repository.groupPathHashes(
        storeId,
        hashes,
        bucketDate(windows.comparison.fromDate),
        bucketDate(windows.comparison.toDate),
      ),
      this.repository.countPaths(
        storeId,
        bucketDate(windows.current.fromDate),
        bucketDate(windows.current.toDate),
      ),
    ]);
    const comparisonMap = new Map(comparisonRows.map((row) => [row.pathHash, row]));
    return {
      window: windows,
      items: currentRows.map((row) => {
        const current = pathSnapshot(row.path, row._sum as Record<string, number | bigint | null>);
        const comparison = pathSnapshot(
          row.path,
          comparisonMap.get(row.pathHash)?._sum as Record<string, number | bigint | null> | undefined,
        );
        return {
          path: row.path,
          current,
          comparison,
          change: metricChanges(pathMetricValues(current), pathMetricValues(comparison)),
        };
      }),
      pagination: { page: query.page, limit: query.limit, total },
      dataQuality: quality(context),
      methodology: this.methodology(),
    };
  }

  async mappingEvidence(
    storeId: string,
    targetType: TargetType,
    query: AnalyticsListQuery,
    now = this.now(),
  ) {
    const context = await this.repository.getStoreContext(storeId);
    if (!context) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows(query, context.ianaTimezone, now);
    const currentFrom = bucketDate(windows.current.fromDate);
    const currentTo = bucketDate(windows.current.toDate);
    const rows = await this.repository.groupTargetEvidence(
      storeId,
      targetType,
      currentFrom,
      currentTo,
      query.page,
      query.limit,
    );
    const adIds = [...new Set(rows.map((row) => row.metaAdId))];
    const targetKeys = [...new Set(rows.map((row) => row.targetKey))];
    const [total, metadata, ads, activeMappings, allRowsForAds] = await Promise.all([
      this.repository.countTargetEvidence(storeId, targetType, currentFrom, currentTo),
      this.repository.findTargetMetadata(storeId, adIds, targetKeys),
      this.repository.findMetaAdsForDisplay(storeId, adIds),
      this.repository.findActiveMappings(storeId, adIds),
      this.repository.groupTargetEvidenceForAds(storeId, targetType, adIds, currentFrom, currentTo),
    ]);
    const metaMap = new Map(metadata.map((row) => [`${row.metaAdId}:${row.targetKey}`, row]));
    const adMap = new Map(ads.map((row) => [row.id, row]));
    const productIds = metadata.flatMap((row) => (row.productId ? [row.productId] : []));
    const collectionIds = metadata.flatMap((row) => (row.collectionId ? [row.collectionId] : []));
    const [products, collections] = await Promise.all([
      this.repository.findProductsForDisplay(storeId, [...new Set(productIds)]),
      this.repository.findCollectionsForDisplay(storeId, [...new Set(collectionIds)]),
    ]);
    const productMap = new Map(products.map((row) => [row.id, row]));
    const collectionMap = new Map(collections.map((row) => [row.id, row]));

    const prelim = rows.map((row) => {
      const meta = metaMap.get(`${row.metaAdId}:${row.targetKey}`) ?? null;
      const interacted = numberValue(row._sum.interactedSessionCount);
      const viewed = numberValue(row._sum.viewedSessionCount);
      const purchased = numberValue(row._sum.linkedPurchaseSessionCount);
      const viewRate = safeRate(viewed, interacted) ?? 0;
      const purchaseRate = safeRate(purchased, interacted) ?? 0;
      const eligible =
        interacted >= MAPPING_SUGGESTION_MIN_SESSIONS && viewRate >= MAPPING_SUGGESTION_MIN_VIEW_RATE;
      const support = Math.min(interacted / 20, 1);
      const suggestedConfidence = eligible
        ? Math.min(
            MAX_PIXEL_ONLY_MAPPING_CONFIDENCE,
            0.45 + support * 0.12 + viewRate * 0.08 + Math.min(purchaseRate * 2, 1) * 0.04,
          )
        : null;
      return {
        metaAdId: row.metaAdId,
        targetKey: row.targetKey,
        meta,
        ad: adMap.get(row.metaAdId) ?? null,
        product: meta?.productId ? productMap.get(meta.productId) ?? null : null,
        collection: meta?.collectionId ? collectionMap.get(meta.collectionId) ?? null : null,
        evidence: {
          interactedSessions: interacted,
          viewedSessions: viewed,
          addToCartSessions: numberValue(row._sum.addToCartSessionCount),
          linkedPurchaseSessions: purchased,
          firstTouchPurchaseSessions: numberValue(row._sum.firstTouchPurchaseSessionCount),
          lastTouchPurchaseSessions: numberValue(row._sum.lastTouchPurchaseSessionCount),
          assistedPurchaseSessions: numberValue(row._sum.assistedPurchaseSessionCount),
          viewRate,
          linkedPurchaseRate: purchaseRate,
        },
        eligible,
        suggestedConfidence,
      };
    });

    const eligibleCountByAd = new Map<string, number>();
    for (const row of allRowsForAds) {
      const interacted = numberValue(row._sum.interactedSessionCount);
      const viewed = numberValue(row._sum.viewedSessionCount);
      const viewRate = safeRate(viewed, interacted) ?? 0;
      const eligible =
        interacted >= MAPPING_SUGGESTION_MIN_SESSIONS && viewRate >= MAPPING_SUGGESTION_MIN_VIEW_RATE;
      if (eligible) eligibleCountByAd.set(row.metaAdId, (eligibleCountByAd.get(row.metaAdId) ?? 0) + 1);
    }

    const items = prelim.map((row) => {
      const existingProducts = activeMappings.products.filter((mapping) => mapping.metaAdId === row.metaAdId);
      const existingCollections = activeMappings.collections.filter((mapping) => mapping.metaAdId === row.metaAdId);
      const sameExisting =
        targetType === 'PRODUCT'
          ? existingProducts.find((mapping) => mapping.productId === row.meta?.productId)
          : existingCollections.find((mapping) => mapping.collectionId === row.meta?.collectionId);
      const merchantConflict =
        targetType === 'PRODUCT'
          ? existingProducts.some(
              (mapping) => mapping.isMerchantConfirmed && mapping.productId !== row.meta?.productId,
            )
          : existingCollections.some(
              (mapping) => mapping.isMerchantConfirmed && mapping.collectionId !== row.meta?.collectionId,
            );
      const shared = row.eligible && (eligibleCountByAd.get(row.metaAdId) ?? 0) > 1;
      let status = 'INSUFFICIENT_EVIDENCE';
      if (sameExisting) status = 'SUPPORTS_EXISTING';
      else if (merchantConflict) status = 'CONFLICTS_WITH_MERCHANT_MAPPING';
      else if (shared) status = 'POSSIBLE_SHARED_SCOPE';
      else if (row.eligible) status = 'REVIEW_SUGGESTION';

      return {
        ad: row.ad,
        targetType,
        product: row.product,
        collection: row.collection,
        productExternalId: row.meta?.productExternalId ?? null,
        variantExternalId: row.meta?.variantExternalId ?? null,
        collectionExternalId: row.meta?.collectionExternalId ?? null,
        evidence: row.evidence,
        suggestion: {
          status,
          suggestedConfidence: row.suggestedConfidence,
          suggestedScope: shared
            ? targetType === 'PRODUCT'
              ? 'MULTI_PRODUCT'
              : 'UNKNOWN'
            : targetType,
          automaticallyActivatesMapping: false,
          exactMappingThreshold: 0.7,
          limitation:
            'First-party behavioral association is mapping evidence, not proof that the ad exclusively targets this Shopify entity.',
        },
        existingMapping: sameExisting ?? null,
      };
    });

    return {
      window: windows.current,
      targetType,
      items,
      pagination: { page: query.page, limit: query.limit, total },
      thresholds: {
        minimumInteractedSessions: MAPPING_SUGGESTION_MIN_SESSIONS,
        minimumViewRate: MAPPING_SUGGESTION_MIN_VIEW_RATE,
        maximumPixelOnlySuggestedConfidence: MAX_PIXEL_ONLY_MAPPING_CONFIDENCE,
      },
      dataQuality: quality(context),
      methodology: this.methodology(),
    };
  }

  private async listAttribution(
    storeId: string,
    dimension: 'SOURCE' | 'META_AD',
    query: AnalyticsListQuery,
    now: Date,
  ) {
    const context = await this.repository.getStoreContext(storeId);
    if (!context) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows(query, context.ianaTimezone, now);
    const currentRows = await this.repository.groupAttribution(
      storeId,
      dimension,
      bucketDate(windows.current.fromDate),
      bucketDate(windows.current.toDate),
      query.page,
      query.limit,
    );
    const keys = currentRows.map((row) => row.dimensionKey);
    const [comparisonRows, total, metadata] = await Promise.all([
      this.repository.groupAttributionKeys(
        storeId,
        dimension,
        keys,
        bucketDate(windows.comparison.fromDate),
        bucketDate(windows.comparison.toDate),
      ),
      this.repository.countAttributionKeys(
        storeId,
        dimension,
        bucketDate(windows.current.fromDate),
        bucketDate(windows.current.toDate),
      ),
      this.repository.findAttributionMetadata(storeId, keys),
    ]);
    const comparisonMap = new Map(comparisonRows.map((row) => [row.dimensionKey, row]));
    const metadataMap = new Map(metadata.map((row) => [row.dimensionKey, row]));
    const adIds = metadata.flatMap((row) => (row.metaAdId ? [row.metaAdId] : []));
    const ads = await this.repository.findMetaAdsForDisplay(storeId, [...new Set(adIds)]);
    const adMap = new Map(ads.map((row) => [row.id, row]));

    return {
      window: windows,
      dimension,
      items: currentRows.map((row) => {
        const current = attributionSnapshot(row._sum as Record<string, number | bigint | null>);
        const comparison = attributionSnapshot(
          comparisonMap.get(row.dimensionKey)?._sum as
            | Record<string, number | bigint | null>
            | undefined,
        );
        const meta = metadataMap.get(row.dimensionKey) ?? null;
        return {
          dimensionKey: row.dimensionKey,
          source: meta?.source ?? null,
          ad: meta?.metaAdId ? adMap.get(meta.metaAdId) ?? null : null,
          metaCampaignExternalId: meta?.metaCampaignExternalId ?? null,
          metaAdSetExternalId: meta?.metaAdSetExternalId ?? null,
          metaAdExternalId: meta?.metaAdExternalId ?? null,
          current,
          comparison,
          change: metricChanges(current, comparison),
        };
      }),
      pagination: { page: query.page, limit: query.limit, total },
      dataQuality: quality(context),
      methodology: this.methodology(),
    };
  }

  private methodology() {
    return {
      source: 'STRIDE_FIRST_PARTY_JOURNEY_PLUS_SHOPIFY_ORDER_TRUTH',
      lookbackDays: LOOKBACK_DAYS,
      firstTouch: 'First observed touch inside the retained 30-day first-party journey window.',
      lastTouch:
        'Last observed touch at or before checkout completion inside the retained 30-day journey window.',
      assistedTouch:
        'An observed touch before the final pre-purchase touch in a Shopify-linked purchase journey.',
      purchaseTruth: 'Only exact non-test, non-cancelled Shopify order links count as purchases.',
      pathSemantics:
        'SESSION paths expose a conversion denominator; JOURNEY paths are purchase-only descriptive paths and intentionally return a null purchase rate.',
      interpretation:
        'Descriptive first-party attribution evidence only; no causal or incrementality claim is implied.',
    };
  }
}

export const pixelAttributionService = new PixelAttributionService();
