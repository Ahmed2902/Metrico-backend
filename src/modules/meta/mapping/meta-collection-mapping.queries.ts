import { Prisma } from '../../../generated/prisma/client.js';
import { AppError } from '../../../errors/app-error.js';


export function jsonOrNull(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null || value === undefined
    ? Prisma.DbNull
    : (value as Prisma.InputJsonValue);
}

export function stableJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function productSignature(
  mappings: Array<{
    productId: string;
    variantId: string | null;
    catalogItemId: string | null;
    granularity: string;
    optionSelector: unknown;
    source: string;
    confidence: number;
    landingUrl?: string | null;
    providerProductId?: string | null;
    providerProductGroupId?: string | null;
  }>,
): string {
  return mappings
    .map((mapping) =>
      [
        mapping.productId,
        mapping.variantId ?? '',
        mapping.catalogItemId ?? '',
        mapping.granularity,
        stableJson(mapping.optionSelector),
        mapping.source,
        mapping.confidence.toFixed(4),
        mapping.landingUrl ?? '',
        mapping.providerProductId ?? '',
        mapping.providerProductGroupId ?? '',
      ].join('|'),
    )
    .sort()
    .join(';');
}

export function collectionSignature(
  mappings: Array<{
    collectionId: string;
    source: string;
    confidence: number;
    landingUrl: string | null;
  }>,
): string {
  return mappings
    .map(
      (mapping) =>
        `${mapping.collectionId}|${mapping.source}|${mapping.confidence.toFixed(4)}|${mapping.landingUrl ?? ''}`,
    )
    .sort()
    .join(';');
}

export async function lockMetaAd(tx: Prisma.TransactionClient, adId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "MetaAd"
    WHERE "id" = ${adId}::uuid
    FOR UPDATE
  `;
  if (rows.length === 0) throw new AppError('Meta ad was not found', 404, 'META_AD_NOT_FOUND');
}

export interface ResolvedCollectionTarget {
  id: string;
  shopifyCollectionId: string;
  title: string;
  handle: string | null;
}

export interface ManualProductTargetInput {
  productId: string;
  variantId?: string | null;
  granularity: 'PRODUCT' | 'PRODUCT_OPTION' | 'VARIANT';
  optionSelector?: Record<string, string[]> | null;
}

export const mappingSelect = {
  id: true,
  metaAdId: true,
  collectionId: true,
  source: true,
  confidence: true,
  evidenceJson: true,
  landingUrl: true,
  isMerchantConfirmed: true,
  collection: {
    select: {
      id: true,
      shopifyCollectionId: true,
      title: true,
      handle: true,
      deletedAt: true,
    },
  },
} as const;
