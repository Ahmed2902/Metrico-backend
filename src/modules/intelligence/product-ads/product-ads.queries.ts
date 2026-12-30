import { Prisma } from '../../../generated/prisma/client.js';
import type { UnifiedAdvertisingPeriod, UnifiedAdvertisingProvider } from '../../advertising/index.js';


export interface UnifiedProductMappingRow {
  id: string;
  adId: string;
  productId: string;
  variantId: string | null;
  granularity: string;
  source: string;
  confidence: number;
  evidence: unknown;
  landingUrl: string | null;
  providerProductId: string | null;
  providerProductGroupId: string | null;
  merchantConfirmed: boolean;
  validFrom: Date;
  validUntil: Date | null;
  ad: {
    id: string;
    providerEntityId: string;
    name: string;
    targetScope: string;
    targetScopeConfidence: number | null;
    targetScopeEvidence: unknown;
    account: {
      id: string;
      provider: UnifiedAdvertisingProvider;
      providerEntityId: string;
      name: string;
      currency: string | null;
    };
    campaign: { id: string; providerEntityId: string; name: string };
    group: { id: string; providerEntityId: string; kind: string; name: string } | null;
  };
  product: {
    id: string;
    shopifyProductId: string;
    title: string;
    status: string;
    deletedAt: Date | null;
  };
  variant: {
    id: string;
    shopifyVariantId: string;
    title: string;
    sku: string | null;
  } | null;
  collectionMappingCount: number;
}

export interface UnifiedProductAdMetricRow {
  period: UnifiedAdvertisingPeriod;
  adId: string;
  accountId: string;
  currency: string | null;
  sourceRows: number;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number | null;
  conversionValue: number | null;
}

export type UnifiedMappingClassification = 'EXACT' | 'SHARED' | 'AMBIGUOUS';

export interface UnifiedMappingResolutionRow {
  adId: string;
  classification: UnifiedMappingClassification;
  productId: string | null;
  confidence: number;
  merchantConfirmed: boolean;
}

export interface UnifiedMappingAccountingRow {
  period: UnifiedAdvertisingPeriod;
  classification: UnifiedMappingClassification;
  provider: UnifiedAdvertisingProvider;
  spend: number;
}

export type RawCandidateRow = { product_id: string; total_count: bigint };
export type RawResolutionRow = {
  ad_id: string;
  classification: UnifiedMappingClassification;
  product_id: string | null;
  confidence: Prisma.Decimal | string | number | null;
  merchant_confirmed: boolean;
};
export type RawAccountingRow = {
  period: UnifiedAdvertisingPeriod;
  classification: UnifiedMappingClassification;
  provider: UnifiedAdvertisingProvider;
  spend: Prisma.Decimal | string | number | null;
};

export function decimal(value: Prisma.Decimal | string | number | null | undefined): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function integer(value: bigint | number | null | undefined): number {
  if (value == null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function uuidList(ids: string[]) {
  return Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
}

/**
 * One product by its primary key. OFFSET 0 keeps the store and deleted conditions of the caller outside: with missing or old table
 * statistics the planner takes the indexes on those columns to be as good as the key, and reads the whole store per lookup.
 */
export const productByKey = (id: Prisma.Sql) => Prisma.sql`LATERAL (
  SELECT by_key."id", by_key."storeId", by_key."deletedAt", by_key."title" FROM "Product" by_key WHERE by_key."id" = ${id} OFFSET 0
)`;

/**
 * The lines of one order, always looked up by the order. Joined freely, a line table that was counted while it was empty (its count is
 * refreshed only now and then) is read from start to end for every order: over 40 seconds for 20,000 orders instead of a tenth of one.
 */
export const linesOfOrder = (orderId: Prisma.Sql) => Prisma.sql`LATERAL (SELECT by_order.* FROM "OrderLineItem" by_order WHERE by_order."orderId" = ${orderId} ORDER BY by_order."shopifyLineItemId" OFFSET 0)`;

/** Ads the platform no longer returns are left out unless `includeDeletedAds`: a read of past spend needs them, a read of what runs now does not. */
export function mappingClassificationCtes(input: { storeId: string; accountIds: string[]; includeDeletedAds?: boolean }) {
  const accountScope =
    input.accountIds.length > 0
      ? Prisma.sql`ad."accountId" IN (${uuidList(input.accountIds)})`
      : Prisma.sql`FALSE`;
  return Prisma.sql`
    active_mapping AS (
      SELECT
        mapping."adId" AS ad_id,
        mapping."productId" AS product_id,
        mapping."confidence" AS confidence,
        mapping."isMerchantConfirmed" AS merchant_confirmed,
        ad."targetScope"::text AS target_scope,
        account."provider"::text AS provider,
        EXISTS (
          SELECT 1
          FROM "AdvertisingCollectionMapping" collection_mapping
          WHERE collection_mapping."adId" = mapping."adId"
            AND collection_mapping."validUntil" IS NULL
        ) AS has_collection_mapping
      FROM "AdvertisingProductMapping" mapping
      INNER JOIN "AdvertisingAd" ad ON ad."id" = mapping."adId"
      INNER JOIN "AdvertisingAccount" account ON account."id" = ad."accountId"
      CROSS JOIN ${productByKey(Prisma.sql`mapping."productId"`)} product
      WHERE mapping."validUntil" IS NULL
        ${input.includeDeletedAds ? Prisma.empty : Prisma.sql`AND ad."deletedAt" IS NULL`}
        AND ${accountScope}
        AND account."storeId" = ${input.storeId}::uuid
        AND product."storeId" = ${input.storeId}::uuid
    ),
    mapping_classification AS (
      SELECT
        active.ad_id,
        MIN(active.provider) AS provider,
        CASE
          WHEN BOOL_OR(active.target_scope IN ('MULTI_PRODUCT', 'COLLECTION') OR active.has_collection_mapping)
            THEN 'SHARED'
          WHEN COUNT(*) FILTER (WHERE active.merchant_confirmed) > 0
            AND COUNT(DISTINCT active.product_id) FILTER (WHERE active.merchant_confirmed) = 1
            THEN 'EXACT'
          WHEN COUNT(*) FILTER (WHERE active.merchant_confirmed) > 0
            THEN 'AMBIGUOUS'
          WHEN COUNT(*) FILTER (WHERE active.confidence >= 0.7) > 0
            AND COUNT(DISTINCT active.product_id) FILTER (WHERE active.confidence >= 0.7) = 1
            THEN 'EXACT'
          ELSE 'AMBIGUOUS'
        END AS classification,
        CASE
          WHEN BOOL_OR(active.target_scope IN ('MULTI_PRODUCT', 'COLLECTION') OR active.has_collection_mapping)
            THEN NULL::uuid
          WHEN COUNT(*) FILTER (WHERE active.merchant_confirmed) > 0
            AND COUNT(DISTINCT active.product_id) FILTER (WHERE active.merchant_confirmed) = 1
            THEN (MIN(active.product_id::text) FILTER (WHERE active.merchant_confirmed))::uuid
          WHEN COUNT(*) FILTER (WHERE active.merchant_confirmed) = 0
            AND COUNT(*) FILTER (WHERE active.confidence >= 0.7) > 0
            AND COUNT(DISTINCT active.product_id) FILTER (WHERE active.confidence >= 0.7) = 1
            THEN (MIN(active.product_id::text) FILTER (WHERE active.confidence >= 0.7))::uuid
          ELSE NULL::uuid
        END AS exact_product_id,
        CASE
          WHEN BOOL_OR(active.target_scope IN ('MULTI_PRODUCT', 'COLLECTION') OR active.has_collection_mapping)
            THEN MAX(active.confidence)
          WHEN COUNT(*) FILTER (WHERE active.merchant_confirmed) > 0
            AND COUNT(DISTINCT active.product_id) FILTER (WHERE active.merchant_confirmed) = 1
            THEN 1::numeric
          WHEN COUNT(*) FILTER (WHERE active.merchant_confirmed) > 0
            THEN MAX(active.confidence) FILTER (WHERE active.merchant_confirmed)
          ELSE COALESCE(MAX(active.confidence) FILTER (WHERE active.confidence >= 0.7), 0)
        END AS confidence,
        BOOL_OR(active.merchant_confirmed) AS merchant_confirmed
      FROM active_mapping active
      GROUP BY active.ad_id
    )
  `;
}
