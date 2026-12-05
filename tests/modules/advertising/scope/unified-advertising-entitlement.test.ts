import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../../../src/errors/app-error.js';
import { demoContext, isDemoData } from '../../../../src/lib/data-mode.js';
import type { PrismaClient } from '../../../../src/generated/prisma/client.js';
import { UnifiedAdvertisingScopeService } from '../../../../src/modules/advertising/scope/unified-advertising-scope.service.js';

const metaAccount = {
  id: '11111111-1111-4111-8111-111111111111',
  provider: 'META' as const,
  providerEntityId: 'act_1',
  name: 'Meta',
  status: 'ACTIVE',
  currency: 'USD',
  timezone: 'UTC',
  lastSyncedAt: new Date(),
};
const googleAccount = {
  id: '22222222-2222-4222-8222-222222222222',
  provider: 'GOOGLE_ADS' as const,
  providerEntityId: '1234567890',
  name: 'Google',
  status: 'ACTIVE',
  currency: 'USD',
  timezone: 'UTC',
  lastSyncedAt: new Date(),
};
const tiktokAccount = {
  id: '33333333-3333-4333-8333-333333333333',
  provider: 'TIKTOK' as const,
  providerEntityId: 'tt_1',
  name: 'TikTok',
  status: 'ACTIVE',
  currency: 'USD',
  timezone: 'UTC',
  lastSyncedAt: new Date(),
};

function state(provider: 'META' | 'TIKTOK' | 'GOOGLE_ADS', selectedExternalIds: string[]) {
  return {
    provider,
    status: 'ACTIVE',
    selectedExternalIds,
    lastSyncedAt: new Date(),
    lastSyncStatus: 'SUCCEEDED',
  };
}

function repository() {
  return {
    connectionStates: vi
      .fn()
      .mockResolvedValue([
        state('META', ['act_1']),
        state('TIKTOK', ['tt_1']),
        state('GOOGLE_ADS', ['1234567890']),
      ]),
    selectedAccounts: vi.fn().mockResolvedValue([metaAccount, tiktokAccount, googleAccount]),
  };
}

describe('unified advertising channel entitlements', () => {
  it.each([false, true])(
    'checks real billing inside demo without bypassing denial=%s',
    async (denied) => {
      const repo = repository();
      repo.connectionStates.mockImplementation(async () => {
        expect(isDemoData()).toBe(true);
        return [state('TIKTOK', ['tt_1'])];
      });
      const billing = {
        requireActive: vi.fn(async () => {
          expect(isDemoData()).toBe(false);
          return { entitlements: { maxAdChannels: 1 }, essentialsAdProvider: 'TIKTOK' };
        }),
        requireAdProviderReadOnly: vi.fn(async () => {
          expect(isDemoData()).toBe(false);
          if (denied) throw new AppError('Channel not included', 403, 'PLAN_AD_CHANNEL_LIMIT');
        }),
      };
      const service = new UnifiedAdvertisingScopeService(repo as never, billing as never);
      await demoContext.run({ client: {} as PrismaClient }, async () => {
        const pending = service.resolve({ storeId: 'store', provider: 'TIKTOK' });
        if (denied) await expect(pending).rejects.toMatchObject({ code: 'PLAN_AD_CHANNEL_LIMIT' });
        else expect((await pending).accounts).toEqual([tiktokAccount]);
        expect(isDemoData()).toBe(true);
      });
      expect(billing.requireAdProviderReadOnly).toHaveBeenCalledWith('store', 'TIKTOK');
    },
  );

  it('keeps every selected provider on Pro', async () => {
    const billing = {
      requireActive: vi.fn().mockResolvedValue({
        entitlements: { maxAdChannels: null },
        essentialsAdProvider: null,
      }),
      requireAdProviderReadOnly: vi.fn(),
    };
    const service = new UnifiedAdvertisingScopeService(repository() as never, billing as never);
    const result = await service.resolve({ storeId: 'store', provider: 'ALL' });
    expect(result.accounts.map((account) => account.provider).sort()).toEqual([
      'GOOGLE_ADS',
      'META',
      'TIKTOK',
    ]);
  });

  it.each([
    ['META', metaAccount],
    ['TIKTOK', tiktokAccount],
    ['GOOGLE_ADS', googleAccount],
  ] as const)(
    'narrows provider=ALL to the Essentials selected %s channel',
    async (selectedProvider, expectedAccount) => {
      const billing = {
        requireActive: vi.fn().mockResolvedValue({
          entitlements: { maxAdChannels: 1 },
          essentialsAdProvider: selectedProvider,
        }),
        requireAdProviderReadOnly: vi.fn(),
      };
      const service = new UnifiedAdvertisingScopeService(repository() as never, billing as never);
      const result = await service.resolve({ storeId: 'store', provider: 'ALL' });
      expect(result.accounts).toEqual([expectedAccount]);
      expect(result.states.map((item) => item.provider)).toEqual([selectedProvider]);
    },
  );

  it('rejects an explicit provider outside the Essentials selected channel', async () => {
    const billing = {
      requireActive: vi.fn().mockResolvedValue({
        entitlements: { maxAdChannels: 1 },
        essentialsAdProvider: 'META',
      }),
      requireAdProviderReadOnly: vi
        .fn()
        .mockRejectedValue(new AppError('Channel not included', 403, 'PLAN_AD_CHANNEL_LIMIT')),
    };
    const service = new UnifiedAdvertisingScopeService(repository() as never, billing as never);
    await expect(
      service.resolve({ storeId: 'store', provider: 'GOOGLE_ADS' }),
    ).rejects.toMatchObject({ code: 'PLAN_AD_CHANNEL_LIMIT', statusCode: 403 });
  });

  it('requires channel selection when Essentials has multiple connected providers and none selected', async () => {
    const billing = {
      requireActive: vi.fn().mockResolvedValue({
        entitlements: { maxAdChannels: 1 },
        essentialsAdProvider: null,
      }),
      requireAdProviderReadOnly: vi
        .fn()
        .mockRejectedValue(
          new AppError('Choose a channel', 409, 'PLAN_CHANNEL_SELECTION_REQUIRED'),
        ),
    };
    const service = new UnifiedAdvertisingScopeService(repository() as never, billing as never);
    await expect(service.resolve({ storeId: 'store', provider: 'ALL' })).rejects.toMatchObject({
      code: 'PLAN_CHANNEL_SELECTION_REQUIRED',
      statusCode: 409,
    });
  });

  it('validates selected account first, then applies its provider entitlement', async () => {
    const billing = {
      requireActive: vi.fn().mockResolvedValue({
        entitlements: { maxAdChannels: 1 },
        essentialsAdProvider: 'META',
      }),
      requireAdProviderReadOnly: vi
        .fn()
        .mockRejectedValue(new AppError('Channel not included', 403, 'PLAN_AD_CHANNEL_LIMIT')),
    };
    const service = new UnifiedAdvertisingScopeService(repository() as never, billing as never);
    await expect(
      service.resolve({ storeId: 'store', provider: 'ALL', accountId: googleAccount.id }),
    ).rejects.toMatchObject({ code: 'PLAN_AD_CHANNEL_LIMIT', statusCode: 403 });
    expect(billing.requireAdProviderReadOnly).toHaveBeenCalledWith('store', 'GOOGLE_ADS');
  });
});
