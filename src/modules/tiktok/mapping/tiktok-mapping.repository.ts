import type { TikTokManualAdTarget } from './tiktok-mapping.schema.js';
import { adConnectionKey } from '../../ad-connections/ad-connection.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { selectedAccountIdsOf, selectedAccountsSelect, selectedCatalogIdsOf, selectedCatalogsSelect } from '../../ad-connections/ad-selection.js';

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;
const optionalJson = (value: unknown): Prisma.InputJsonValue | undefined =>
  value == null ? undefined : json(value);

export class TikTokMappingRepository {
  async loadDataset(storeId: string) {
    const connection = await prisma.adConnection.findUnique({
      where: adConnectionKey(storeId, 'TIKTOK'),
      select: { ...selectedCatalogsSelect.TIKTOK, ...selectedAccountsSelect.TIKTOK },
    });
    if (!connection) return null;
    const selectedCatalogIds = selectedCatalogIdsOf(connection);
    const selectedAccountIds = selectedAccountIdsOf(connection);

    return prisma.store.findUnique({
      where: { id: storeId },
      select: {
        id: true,
        myshopifyDomain: true,
        primaryDomainHost: true,
        variants: {
          where: { deletedAt: null },
          select: {
            id: true,
            shopifyVariantId: true,
            sku: true,
            barcode: true,
            productId: true,
            options: true,
            product: { select: { shopifyProductId: true, title: true, handle: true } },
          },
        },
        tiktokCatalogs: {
          where: { tiktokCatalogId: { in: selectedCatalogIds } },
          select: {
            items: {
              where: { deletedAt: null },
              select: {
                id: true,
                tiktokProductId: true,
                retailerId: true,
                itemGroupId: true,
                title: true,
                size: true,
                color: true,
                pattern: true,
                url: true,
              },
            },
          },
        },
        tiktokAdvertisers: {
          where: { advertiserId: { in: selectedAccountIds } },
          select: {
            ads: {
              where: { deletedAt: null },
              select: {
                id: true,
                tiktokAdId: true,
                landingPageUrl: true,
                catalogId: true,
                productSetId: true,
                creativeJson: true,
                targetScopeEvidence: true,
                rawJson: true,
              },
            },
          },
        },
      },
    });
  }

  updateAdTargetScope(
    id: string,
    targetScope:
      | 'STORE'
      | 'COLLECTION'
      | 'PRODUCT'
      | 'PRODUCT_OPTION'
      | 'VARIANT'
      | 'MULTI_PRODUCT'
      | 'UNKNOWN',
    confidence: number,
    evidence: unknown,
  ) {
    return prisma.tikTokAd.update({
      where: { id },
      data: { targetScope, targetScopeConfidence: confidence, targetScopeEvidence: json(evidence) },
    });
  }

  async replaceAutomaticCatalogMappings(
    catalogItemId: string,
    mappings: Array<{
      variantId: string;
      source: 'RETAILER_ID_SKU' | 'URL' | 'PRODUCT_GROUP' | 'INFERRED';
      confidence: number;
    }>,
  ) {
    return prisma.$transaction(async (tx) => {
      const confirmed = await tx.tikTokCatalogItemVariantMapping.findMany({
        where: { catalogItemId, validUntil: null, isMerchantConfirmed: true },
      });
      if (confirmed.length) return confirmed;
      await tx.tikTokCatalogItemVariantMapping.updateMany({
        where: { catalogItemId, validUntil: null, isMerchantConfirmed: false },
        data: { validUntil: new Date() },
      });
      return Promise.all(
        mappings.map((mapping) =>
          tx.tikTokCatalogItemVariantMapping.create({
            data: { catalogItemId, ...mapping, isMerchantConfirmed: false },
          }),
        ),
      );
    });
  }

  async replaceAutomaticAdMappings(
    tiktokAdId: string,
    mappings: Array<{
      productId: string;
      variantId?: string | null;
      catalogItemId?: string | null;
      granularity: 'PRODUCT' | 'PRODUCT_OPTION' | 'VARIANT';
      source: 'CATALOG_ITEM' | 'LANDING_PAGE' | 'CREATIVE_PRODUCT_DATA' | 'INFERRED';
      confidence: number;
      evidenceJson?: unknown;
      landingUrl?: string | null;
      providerProductId?: string | null;
      providerProductGroupId?: string | null;
    }>,
  ) {
    return prisma.$transaction(async (tx) => {
      const confirmed = await tx.tikTokAdProductMapping.findMany({
        where: { tiktokAdId, validUntil: null, isMerchantConfirmed: true },
      });
      if (confirmed.length) return confirmed;
      await tx.tikTokAdProductMapping.updateMany({
        where: { tiktokAdId, validUntil: null, isMerchantConfirmed: false },
        data: { validUntil: new Date() },
      });
      return Promise.all(
        mappings.map((mapping) =>
          tx.tikTokAdProductMapping.create({
            data: {
              tiktokAdId,
              productId: mapping.productId,
              variantId: mapping.variantId ?? null,
              catalogItemId: mapping.catalogItemId ?? null,
              granularity: mapping.granularity,
              source: mapping.source,
              confidence: mapping.confidence,
              evidenceJson: optionalJson(mapping.evidenceJson),
              landingUrl: mapping.landingUrl ?? null,
              providerProductId: mapping.providerProductId ?? null,
              providerProductGroupId: mapping.providerProductGroupId ?? null,
              isMerchantConfirmed: false,
            },
          }),
        ),
      );
    });
  }

  async replaceManualAdTarget(storeId: string, externalAdId: string, target: TikTokManualAdTarget) {
    const links = target.targetType === 'LANDING_PAGE' ? [] : target.products;
    if (new Set(links.map((link) => link.productId)).size !== links.length) return null;
    return prisma.$transaction(async (tx) => {
      const ad = await tx.tikTokAd.findFirst({
        where: { tiktokAdId: externalAdId, advertiser: { storeId }, deletedAt: null },
        select: { id: true },
      });
      if (!ad) return null;
      for (const link of links) {
        const product = await tx.product.findFirst({
          where: { id: link.productId, storeId, deletedAt: null },
          select: { id: true },
        });
        if (!product) return null;
        if (
          link.variantId &&
          !(await tx.productVariant.findFirst({
            where: { id: link.variantId, productId: link.productId, storeId, deletedAt: null },
            select: { id: true },
          }))
        )
          return null;
      }
      await tx.tikTokAdProductMapping.updateMany({
        where: { tiktokAdId: ad.id, validUntil: null },
        data: { validUntil: new Date() },
      });
      await tx.tikTokAd.update({
        where: { id: ad.id },
        data: {
          targetScope:
            target.targetType === 'LANDING_PAGE'
              ? 'STORE'
              : target.targetType === 'MULTI_PRODUCT'
                ? 'MULTI_PRODUCT'
                : links[0]?.variantId
                  ? 'VARIANT'
                  : 'PRODUCT',
          targetScopeConfidence: 1,
          targetScopeEvidence: json({ reason: 'merchant_confirmed_target', ...target }),
        },
      });
      const mappings = [];
      for (const link of links)
        mappings.push(
          await tx.tikTokAdProductMapping.create({
            data: {
              tiktokAdId: ad.id,
              productId: link.productId,
              variantId: link.variantId ?? null,
              granularity: link.variantId ? 'VARIANT' : 'PRODUCT',
              source: 'MANUAL',
              confidence: 1,
              isMerchantConfirmed: true,
            },
          }),
        );
      return { tiktokAdId: ad.id, targetType: target.targetType, mappings };
    });
  }

  async replaceManualAdMapping(
    storeId: string,
    externalAdId: string,
    productId: string,
    variantId: string | null,
  ) {
    const ad = await prisma.tikTokAd.findFirst({
      where: { tiktokAdId: externalAdId, advertiser: { storeId }, deletedAt: null },
      select: { id: true },
    });
    const product = await prisma.product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
      select: { id: true },
    });
    if (!ad || !product) return null;
    if (variantId) {
      const variant = await prisma.productVariant.findFirst({
        where: { id: variantId, storeId, productId, deletedAt: null },
        select: { id: true },
      });
      if (!variant) return null;
    }
    return prisma.$transaction(async (tx) => {
      await tx.tikTokAdProductMapping.updateMany({
        where: { tiktokAdId: ad.id, validUntil: null },
        data: { validUntil: new Date() },
      });
      await tx.tikTokAd.update({
        where: { id: ad.id },
        data: {
          targetScope: variantId ? 'VARIANT' : 'PRODUCT',
          targetScopeConfidence: 1,
          targetScopeEvidence: { reason: 'merchant_confirmed_mapping', productId, variantId },
        },
      });
      return tx.tikTokAdProductMapping.create({
        data: {
          tiktokAdId: ad.id,
          productId,
          variantId,
          granularity: variantId ? 'VARIANT' : 'PRODUCT',
          source: 'MANUAL',
          confidence: 1,
          isMerchantConfirmed: true,
        },
      });
    });
  }

  async replaceManualCatalogMapping(storeId: string, catalogItemId: string, variantId: string) {
    const [item, variant] = await Promise.all([
      prisma.tikTokCatalogItem.findFirst({
        where: { id: catalogItemId, catalog: { storeId }, deletedAt: null },
        select: { id: true },
      }),
      prisma.productVariant.findFirst({
        where: { id: variantId, storeId, deletedAt: null },
        select: { id: true },
      }),
    ]);
    if (!item || !variant) return null;
    return prisma.$transaction(async (tx) => {
      await tx.tikTokCatalogItemVariantMapping.updateMany({
        where: { catalogItemId, validUntil: null },
        data: { validUntil: new Date() },
      });
      return tx.tikTokCatalogItemVariantMapping.create({
        data: {
          catalogItemId,
          variantId,
          source: 'MANUAL',
          confidence: 1,
          isMerchantConfirmed: true,
        },
      });
    });
  }
}
