import { beforeEach, describe, expect, it, vi } from 'vitest';
const tx = vi.hoisted(() => ({
  tikTokAd: { findFirst: vi.fn(), update: vi.fn() },
  product: { findFirst: vi.fn() },
  productVariant: { findFirst: vi.fn() },
  tikTokAdProductMapping: { updateMany: vi.fn(), create: vi.fn() },
}));
vi.mock('../../src/lib/prisma.js', () => ({
  prisma: { $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) },
}));
import { TikTokMappingRepository } from '../../src/modules/tiktok/mapping/tiktok-mapping.repository.js';
import { TikTokMappingService } from '../../src/modules/tiktok/mapping/tiktok-mapping.service.js';
import { tiktokManualAdTargetSchema } from '../../src/modules/tiktok/mapping/tiktok-mapping.schema.js';
const p1 = '11111111-1111-4111-8111-111111111111';
const p2 = '22222222-2222-4222-8222-222222222222';
const repo = new TikTokMappingRepository();
beforeEach(() => {
  vi.clearAllMocks();
  tx.tikTokAd.findFirst.mockResolvedValue({ id: 'ad' });
  tx.product.findFirst.mockResolvedValue({ id: p1 });
  tx.productVariant.findFirst.mockResolvedValue({ id: 'variant' });
  tx.tikTokAdProductMapping.create.mockImplementation(async ({ data }) => data);
});
describe('merchant ad targets', () => {
  it('validates single, multi and page targets without accepting empty or unsafe selections', () => {
    for (const input of [
      { targetType: 'SINGLE_PRODUCT', products: [] },
      { targetType: 'MULTI_PRODUCT', products: [{ productId: p1 }] },
      { targetType: 'LANDING_PAGE', landingPageUrl: 'javascript:alert(1)' },
      { targetType: 'LANDING_PAGE', landingPageUrl: 'https://user:pass@example.com' },
    ])
      expect(tiktokManualAdTargetSchema.safeParse(input).success).toBe(false);
    expect(
      tiktokManualAdTargetSchema.safeParse({
        targetType: 'MULTI_PRODUCT',
        products: [{ productId: p1 }, { productId: p2 }],
      }).success,
    ).toBe(true);
  });
  it('saves all selected products and expires previous links in the same transaction', async () => {
    const result = await repo.replaceManualAdTarget('store', 'external-ad', {
      targetType: 'MULTI_PRODUCT',
      products: [{ productId: p1 }, { productId: p2 }],
    });
    expect(result?.mappings).toHaveLength(2);
    expect(tx.product.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ storeId: 'store' }) }),
    );
    expect(tx.tikTokAdProductMapping.updateMany).toHaveBeenCalledOnce();
    expect(tx.tikTokAd.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ targetScope: 'MULTI_PRODUCT', targetScopeConfidence: 1 }),
      }),
    );
  });
  it('rejects foreign products and mismatched variants before replacing existing links', async () => {
    tx.product.findFirst.mockResolvedValueOnce(null);
    expect(
      await repo.replaceManualAdTarget('store', 'ad', {
        targetType: 'SINGLE_PRODUCT',
        products: [{ productId: p1 }],
      }),
    ).toBeNull();
    tx.productVariant.findFirst.mockResolvedValueOnce(null);
    expect(
      await repo.replaceManualAdTarget('store', 'ad', {
        targetType: 'SINGLE_PRODUCT',
        products: [{ productId: p1, variantId: p2 }],
      }),
    ).toBeNull();
    expect(tx.tikTokAdProductMapping.updateMany).not.toHaveBeenCalled();
  });
  it('stores a page target and clears product assignments without creating invented product links', async () => {
    await repo.replaceManualAdTarget('store', 'ad', {
      targetType: 'LANDING_PAGE',
      landingPageUrl: 'https://store.com/pages/summer',
    });
    expect(tx.tikTokAdProductMapping.create).not.toHaveBeenCalled();
    expect(tx.tikTokAd.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          targetScope: 'STORE',
          targetScopeEvidence: expect.objectContaining({
            reason: 'merchant_confirmed_target',
            landingPageUrl: 'https://store.com/pages/summer',
          }),
        }),
      }),
    );
  });
  it('keeps confirmed page targets when automatic matching runs again', async () => {
    const dataset = {
      myshopifyDomain: 'store.myshopify.com',
      primaryDomainHost: null,
      variants: [],
      tiktokCatalogs: [],
      tiktokAdvertisers: [
        {
          ads: [
            {
              id: 'ad',
              tiktokAdId: 'external',
              targetScopeEvidence: {
                reason: 'merchant_confirmed_target',
                targetType: 'LANDING_PAGE',
              },
            },
          ],
        },
      ],
    };
    const repository = {
      loadDataset: vi.fn().mockResolvedValue(dataset),
      replaceAutomaticAdMappings: vi.fn(),
    };
    const project = { projectTikTokAd: vi.fn() };
    await new TikTokMappingService(repository as never, project as never).resolveMappings('store');
    expect(repository.replaceAutomaticAdMappings).not.toHaveBeenCalled();
    expect(project.projectTikTokAd).toHaveBeenCalledWith('ad');
  });
});
