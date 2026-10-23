import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import { TikTokMappingRepository } from '../../../src/modules/tiktok/mapping/tiktok-mapping.repository.js';
import { TikTokMappingService } from '../../../src/modules/tiktok/mapping/tiktok-mapping.service.js';
import * as resolver from '../../../src/modules/tiktok/mapping/tiktok-mapping.resolver.js';

afterEach(() => vi.restoreAllMocks());
describe('merchant product links survive TikTok synchronization', () => {
  it('changes native target scope and mapping together after tenant/product validation', async () => {
    vi.spyOn(prisma.tikTokAd, 'findFirst').mockResolvedValue({ id: 'ad' } as never);
    const product = vi
      .spyOn(prisma.product, 'findFirst')
      .mockResolvedValue({ id: 'product' } as never);
    const tx = {
      tikTokAd: { update: vi.fn() },
      tikTokAdProductMapping: {
        updateMany: vi.fn(),
        create: vi.fn().mockResolvedValue({ tiktokAdId: 'ad' }),
      },
    };
    vi.spyOn(prisma, '$transaction').mockImplementation(async (work: unknown) =>
      (work as (client: unknown) => Promise<unknown>)(tx),
    );
    await new TikTokMappingRepository().replaceManualAdMapping(
      'store',
      'external-ad',
      'product',
      null,
    );
    expect(product).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'product', storeId: 'store', deletedAt: null } }),
    );
    expect(tx.tikTokAd.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ad' },
        data: expect.objectContaining({ targetScope: 'PRODUCT', targetScopeConfidence: 1 }),
      }),
    );
    expect(tx.tikTokAdProductMapping.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          source: 'MANUAL',
          isMerchantConfirmed: true,
          productId: 'product',
        }),
      }),
    );
  });
  it('rejects another store’s product before writing', async () => {
    vi.spyOn(prisma.tikTokAd, 'findFirst').mockResolvedValue({ id: 'ad' } as never);
    vi.spyOn(prisma.product, 'findFirst').mockResolvedValue(null);
    const transaction = vi.spyOn(prisma, '$transaction');
    expect(
      await new TikTokMappingRepository().replaceManualAdMapping('store', 'ad', 'foreign', null),
    ).toBeNull();
    expect(transaction).not.toHaveBeenCalled();
  });
  it('preserves merchant target scope when automatic resolution has a different guess', async () => {
    vi.spyOn(resolver, 'resolveTikTokAd').mockReturnValue({
      mappings: [],
      targetScope: 'UNKNOWN',
      confidence: 0,
      evidence: {},
    });
    const repository = {
      loadDataset: vi
        .fn()
        .mockResolvedValue({
          myshopifyDomain: 'store.myshopify.com',
          primaryDomainHost: null,
          variants: [],
          tiktokCatalogs: [],
          tiktokAdvertisers: [{ ads: [{ id: 'ad' }] }],
        }),
      replaceAutomaticAdMappings: vi.fn().mockResolvedValue([{ isMerchantConfirmed: true }]),
      updateAdTargetScope: vi.fn(),
    };
    const projection = { projectTikTokAd: vi.fn() };
    await new TikTokMappingService(repository as never, projection as never).resolveMappings(
      'store',
    );
    expect(repository.updateAdTargetScope).not.toHaveBeenCalled();
    expect(projection.projectTikTokAd).toHaveBeenCalledWith('ad');
  });
});
