import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';

type Tx = Prisma.TransactionClient;
const googleScope = (storeId: string) => ({ account: { storeId, provider: 'GOOGLE_ADS' as const } });

/** Writes inside one projection transaction. */
export class GoogleAdsMappingWriter {
  constructor(
    private readonly tx: Tx,
    private readonly storeId: string,
  ) {}

  /** End unconfirmed landing-page mappings so the projection can rebuild them. */
  async expireLandingPageMappings(now: Date) {
    const where = {
      validUntil: null,
      source: 'LANDING_PAGE' as const,
      isMerchantConfirmed: false,
      ad: googleScope(this.storeId),
    };
    await this.tx.advertisingProductMapping.updateMany({ where, data: { validUntil: now } });
    await this.tx.advertisingCollectionMapping.updateMany({ where, data: { validUntil: now } });
  }

  async resetTargetScopes(adIds: string[], protectedAdIds: string[]) {
    await this.tx.advertisingAd.updateMany({
      where: { id: { in: adIds, notIn: protectedAdIds }, ...googleScope(this.storeId) },
      data: {
        targetScope: 'UNKNOWN',
        targetScopeConfidence: null,
        targetScopeEvidence: Prisma.DbNull,
      },
    });
  }

  async upsertProductMapping(input: {
    id: string;
    adId: string;
    productId: string;
    variantId: string | null;
    landingUrl: string;
    now: Date;
  }) {
    const evidenceJson = {
      provider: 'GOOGLE_ADS',
      matchedBy: input.variantId ? 'SHOPIFY_PRODUCT_VARIANT_URL' : 'SHOPIFY_PRODUCT_URL',
      url: input.landingUrl,
    };
    const providerData = { provider: 'GOOGLE_ADS', deterministic: true };
    const granularity = input.variantId ? ('VARIANT' as const) : ('PRODUCT' as const);
    await this.tx.advertisingProductMapping.upsert({
      where: { id: input.id },
      create: {
        id: input.id,
        adId: input.adId,
        productId: input.productId,
        variantId: input.variantId,
        granularity,
        source: 'LANDING_PAGE',
        confidence: new Prisma.Decimal(1),
        evidenceJson,
        landingUrl: input.landingUrl,
        providerData,
        validFrom: input.now,
      },
      update: {
        variantId: input.variantId,
        granularity,
        confidence: new Prisma.Decimal(1),
        evidenceJson,
        landingUrl: input.landingUrl,
        providerData,
        validUntil: null,
      },
    });
  }

  async upsertCollectionMapping(input: {
    id: string;
    adId: string;
    collectionId: string;
    landingUrl: string;
    now: Date;
  }) {
    const evidenceJson = {
      provider: 'GOOGLE_ADS',
      matchedBy: 'SHOPIFY_COLLECTION_URL',
      url: input.landingUrl,
    };
    const providerData = { provider: 'GOOGLE_ADS', deterministic: true };
    await this.tx.advertisingCollectionMapping.upsert({
      where: { id: input.id },
      create: {
        id: input.id,
        adId: input.adId,
        collectionId: input.collectionId,
        source: 'LANDING_PAGE',
        confidence: new Prisma.Decimal(1),
        evidenceJson,
        landingUrl: input.landingUrl,
        providerData,
        validFrom: input.now,
      },
      update: {
        confidence: new Prisma.Decimal(1),
        evidenceJson,
        landingUrl: input.landingUrl,
        providerData,
        validUntil: null,
      },
    });
  }

  async markTargetScope(adId: string, scope: 'PRODUCT' | 'VARIANT' | 'COLLECTION', url: string) {
    await this.tx.advertisingAd.update({
      where: { id: adId },
      data: {
        targetScope: scope,
        targetScopeConfidence: new Prisma.Decimal(1),
        targetScopeEvidence: { provider: 'GOOGLE_ADS', matchedBy: 'LANDING_PAGE', url },
      },
    });
  }
}

export class GoogleAdsMappingRepository {
  loadProjectionInputs(storeId: string) {
    return Promise.all([
      prisma.store.findUnique({
        where: { id: storeId },
        select: { myshopifyDomain: true, primaryDomainHost: true },
      }),
      prisma.advertisingAd.findMany({
        where: { deletedAt: null, landingPageUrl: { not: null }, ...googleScope(storeId) },
        select: { id: true, landingPageUrl: true },
      }),
      prisma.product.findMany({
        where: { storeId, deletedAt: null, handle: { not: null } },
        select: {
          id: true,
          handle: true,
          variants: {
            where: { deletedAt: null },
            select: { id: true, shopifyVariantId: true },
          },
        },
      }),
      prisma.collection.findMany({
        where: { storeId, deletedAt: null, handle: { not: null } },
        select: { id: true, handle: true },
      }),
      prisma.advertisingProductMapping.findMany({
        where: { validUntil: null, isMerchantConfirmed: true, ad: googleScope(storeId) },
        select: { adId: true },
        distinct: ['adId'],
      }),
      prisma.advertisingCollectionMapping.findMany({
        where: { validUntil: null, isMerchantConfirmed: true, ad: googleScope(storeId) },
        select: { adId: true },
        distinct: ['adId'],
      }),
    ]);
  }

  inTransaction<T>(storeId: string, work: (writer: GoogleAdsMappingWriter) => Promise<T>) {
    return prisma.$transaction((tx) => work(new GoogleAdsMappingWriter(tx, storeId)));
  }
}

export const googleAdsMappingRepository = new GoogleAdsMappingRepository();
