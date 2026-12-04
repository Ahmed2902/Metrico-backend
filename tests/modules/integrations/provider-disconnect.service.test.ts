import { beforeEach, expect, it, vi } from 'vitest';
const { tx, invalidate } = vi.hoisted(() => ({
  tx: {
    adConnection: { updateMany: vi.fn() },
    conversionDestination: { updateMany: vi.fn() },
  },
  invalidate: vi.fn(),
}));
vi.mock('../../../src/lib/prisma.js', () => ({
  prisma: { $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) },
}));
vi.mock('../../../src/lib/store-decision-cache.js', () => ({
  invalidateStoreDecisionCaches: invalidate,
}));
import { disconnectAdvertisingProvider } from '../../../src/modules/integrations/provider-disconnect.service.js';
beforeEach(() => {
  vi.resetAllMocks();
});
it.each(['META', 'TIKTOK'] as const)(
  'erases %s authorization and every destination credential, scoped to this store',
  async (provider) => {
    await expect(disconnectAdvertisingProvider('store-a', provider)).resolves.toEqual({
      disconnected: true,
    });
    // One generic statement, scoped to this store and this channel only.
    expect(tx.adConnection.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.adConnection.updateMany).toHaveBeenCalledWith({
      where: { provider, storeId: 'store-a' },
      data: expect.objectContaining({
        status: 'DISCONNECTED',
        accessTokenCiphertext: '',
        refreshTokenCiphertext: null,
        refreshTokenExpiresAt: null,
        externalUserId: null,
        externalBusinessId: null,
        scopes: [],
        selectedAccountIds: [],
        selectedCatalogIds: [],
      }),
    });
    expect(tx.conversionDestination.updateMany).toHaveBeenCalledWith({
      where: { storeId: 'store-a', provider },
      data: { status: 'DISABLED', accessTokenCiphertext: null },
    });
    expect(invalidate).toHaveBeenCalledWith('store-a');
  },
);
it('does not report success or invalidate reads when the destination update fails', async () => {
  tx.conversionDestination.updateMany.mockRejectedValue(new Error('database unavailable'));
  await expect(disconnectAdvertisingProvider('store-a', 'META')).rejects.toThrow(
    'database unavailable',
  );
  expect(invalidate).not.toHaveBeenCalled();
});
