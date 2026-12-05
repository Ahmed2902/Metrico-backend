import { prisma } from '../../../lib/prisma.js';

export const signalEnrichmentRepository = {
  findSourceEvent(sourceEventId: string, storeId: string) {
    return prisma.storefrontEvent.findFirst({
      where: { id: sourceEventId, storeId, adSharingAllowed: true },
      select: { browserMatchCiphertext: true, browserMatchExpiresAt: true, shopifyCheckoutToken: true, eventAt: true },
    });
  },

  findStoreForMatching(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { myshopifyDomain: true, signalIdentityKey: { select: { secretCiphertext: true } }, shopifyConnection: true },
    });
  },

  /** Create the per-store identity key only while the install generation is still active. */
  createIdentityKeyIfActive(storeId: string, generated: string, sourceGenerationAt: Date | undefined) {
    return prisma.$transaction(async tx => {
      // Withdrawal and installation changes serialize against this same row.
      await tx.$queryRaw`SELECT "storeId" FROM "ShopifyConnection" WHERE "storeId" = ${storeId}::uuid FOR UPDATE`;
      await tx.$executeRaw`INSERT INTO "StoreSignalIdentityKey" ("storeId", "secretCiphertext") SELECT ${storeId}::uuid, ${generated} WHERE EXISTS (SELECT 1 FROM "ShopifyConnection" c WHERE c."storeId" = ${storeId}::uuid AND c."status" = 'ACTIVE' AND c."installedAt" = ${sourceGenerationAt}) ON CONFLICT ("storeId") DO NOTHING`;
      return (await tx.storeSignalIdentityKey.findUnique({ where: { storeId }, select: { secretCiphertext: true } }))?.secretCiphertext ?? null;
    });
  },
};
