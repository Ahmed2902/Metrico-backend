import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../../src/config/env.js';
import { encryptSecret } from '../../../src/modules/integrations/integration.utils.js';
import type { MetaRepository } from '../../../src/modules/meta/meta.repository.js';
import { MetaAuthService } from '../../../src/modules/meta/shared/meta-auth.service.js';
import type { MetaApiService } from '../../../src/modules/meta/shared/meta-api.service.js';
import { createMetaOAuthState } from '../../../src/modules/meta/meta.utils.js';
import {
  decryptMetaCredentials,
  encryptManualMetaCredentials,
} from '../../../src/modules/meta/shared/meta-credentials.js';

const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const storeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const connectionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const requestedScopes = ['ads_read', 'business_management', 'catalog_management'];

function build(options?: { role?: 'OWNER' | 'ADMIN' | 'MEMBER'; scopes?: string[] }) {
  const scopes = options?.scopes ?? requestedScopes;
  const repository = {
    findMembership: vi.fn().mockResolvedValue({ role: options?.role ?? 'OWNER' }),
    upsertConnection: vi.fn().mockImplementation((input) =>
      Promise.resolve({
        id: connectionId,
        storeId,
        metaUserId: 'meta-user-1',
        metaBusinessId: null,
        selectedAdAccountIds: [],
        selectedCatalogIds: [],
        scopes: input.scopes,
        apiVersion: input.apiVersion,
        tokenExpiresAt: input.tokenExpiresAt,
      }),
    ),
    findConnectionForStore: vi.fn(),
    markConnectionReauthRequired: vi.fn().mockResolvedValue(undefined),
  } as unknown as MetaRepository;

  const apiService = {
    listAdAccounts: vi.fn().mockResolvedValue([{ id: 'act_123', name: 'Test account' }]),
    exchangeAuthorizationCode: vi.fn().mockResolvedValue({
      accessToken: 'long-lived-meta-token',
      expiresInSeconds: 5_184_000,
    }),
    inspectAccessToken: vi.fn().mockResolvedValue({
      appId: 'test-meta-app-id',
      userId: 'meta-user-1',
      isValid: true,
      expiresAt: new Date(Date.now() + 5_184_000_000),
      scopes,
    }),
  } as unknown as MetaApiService;

  return { repository, apiService, service: new MetaAuthService(repository, apiService) };
}

afterEach(() => {
  vi.restoreAllMocks();
  env.NODE_ENV = 'test';
});

describe('MetaAuthService', () => {
  const manual = {
    accessToken: 'merchant-owned-token',
    appId: '123456789',
    appSecret: 'a'.repeat(32),
  };

  function manualService(options?: { role?: 'OWNER' | 'ADMIN' | 'MEMBER'; scopes?: string[] }) {
    const result = build(options);
    vi.mocked(result.apiService.inspectAccessToken).mockResolvedValue({
      appId: manual.appId,
      userId: 'merchant-system-user',
      isValid: true,
      expiresAt: new Date(Date.now() + 3_600_000),
      scopes: options?.scopes ?? ['ads_read'],
    });
    return result;
  }

  it('validates external-app credentials before encrypting them and resetting asset selection', async () => {
    const { service, repository, apiService } = manualService();
    const result = await service.connectManualToken(userId, storeId, manual);
    expect(apiService.inspectAccessToken).toHaveBeenCalledWith(manual.accessToken, manual);
    expect(apiService.listAdAccounts).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: '',
        accessToken: manual.accessToken,
        appSecret: manual.appSecret,
      }),
    );
    const saved = vi.mocked(repository.upsertConnection).mock.calls[0]![0];
    expect(saved.resetAssets).toBe(true);
    expect(saved.accessTokenCiphertext).not.toContain(manual.accessToken);
    expect(saved.accessTokenCiphertext).not.toContain(manual.appSecret);
    expect(decryptMetaCredentials(saved.accessTokenCiphertext)).toEqual(manual);
    expect(result).toMatchObject({
      connectionMethod: 'MANUAL_TOKEN',
      accessibleAdAccounts: 1,
      scopes: ['ads_read'],
    });
    expect(JSON.stringify(result)).not.toContain(manual.accessToken);
    expect(JSON.stringify(result)).not.toContain(manual.appSecret);
    vi.mocked(repository.findConnectionForStore).mockResolvedValue({
      ...saved,
      id: connectionId,
      status: 'ACTIVE',
      selectedAdAccountIds: [],
      selectedCatalogIds: [],
      metaBusinessId: null,
      adAccounts: [],
      lastSyncedAt: null,
    } as never);
    await expect(service.getApiContext(storeId)).resolves.toMatchObject({
      accessToken: manual.accessToken,
      appSecret: manual.appSecret,
    });
  });

  it('checks the store role before inspecting a manual token', async () => {
    const { service, repository, apiService } = manualService({ role: 'MEMBER' });
    await expect(service.connectManualToken(userId, storeId, manual)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(apiService.inspectAccessToken).not.toHaveBeenCalled();
    expect(repository.upsertConnection).not.toHaveBeenCalled();
  });

  it.each([
    { change: { isValid: false }, code: 'INVALID_META_ACCESS_TOKEN' },
    { change: { appId: 'different-app' }, code: 'INVALID_META_ACCESS_TOKEN' },
    { change: { expiresAt: new Date(Date.now() - 1_000) }, code: 'META_REAUTH_REQUIRED' },
    { change: { scopes: ['ads_management'] }, code: 'META_ADS_READ_REQUIRED' },
  ])(
    'preserves the current connection when manual validation fails: $code',
    async ({ change, code }) => {
      const { service, repository, apiService } = manualService();
      const current = await apiService.inspectAccessToken('unused');
      vi.mocked(apiService.inspectAccessToken).mockResolvedValue({ ...current, ...change });
      await expect(service.connectManualToken(userId, storeId, manual)).rejects.toMatchObject({
        code,
      });
      expect(repository.upsertConnection).not.toHaveBeenCalled();
      expect(repository.markConnectionReauthRequired).not.toHaveBeenCalled();
    },
  );

  it('rejects a token with no accessible ad accounts before saving', async () => {
    const { service, repository, apiService } = manualService();
    vi.mocked(apiService.listAdAccounts).mockResolvedValue([]);
    await expect(service.connectManualToken(userId, storeId, manual)).rejects.toMatchObject({
      code: 'META_NO_AD_ACCOUNTS',
    });
    expect(repository.upsertConnection).not.toHaveBeenCalled();
  });

  it('does not echo a provider failure containing the supplied credentials', async () => {
    const { service, repository, apiService } = manualService();
    vi.mocked(apiService.inspectAccessToken).mockRejectedValue(
      new Error(`Invalid ${manual.accessToken} ${manual.appSecret}`),
    );
    const error = await service.connectManualToken(userId, storeId, manual).catch((error) => error);
    expect(error.message).not.toContain(manual.accessToken);
    expect(error.message).not.toContain(manual.appSecret);
    expect(repository.upsertConnection).not.toHaveBeenCalled();
  });

  it('requires an owner or admin before starting OAuth', async () => {
    const { service } = build({ role: 'MEMBER' });
    await expect(service.startInstall(userId, storeId)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it.each(['different-user', 'manual-source', 'corrupt-credential'])(
    'resets previous assets when OAuth replaces %s',
    async (kind) => {
      const { repository, service } = build();
      vi.mocked(repository.findConnectionForStore).mockResolvedValue({
        metaUserId: kind === 'different-user' ? 'previous-user' : 'meta-user-1',
        accessTokenCiphertext:
          kind === 'manual-source'
            ? encryptManualMetaCredentials(manual)
            : kind === 'corrupt-credential'
              ? 'invalid-envelope'
              : encryptSecret('old-oauth-token'),
      } as never);
      await service.completeInstall('oauth-code', createMetaOAuthState(userId, storeId));
      expect(repository.upsertConnection).toHaveBeenCalledWith(
        expect.objectContaining({ resetAssets: true }),
      );
    },
  );

  it('preserves selected assets when the same OAuth user upgrades permissions', async () => {
    const { repository, service } = build();
    vi.mocked(repository.findConnectionForStore).mockResolvedValue({
      metaUserId: 'meta-user-1',
      accessTokenCiphertext: encryptSecret('old-oauth-token'),
    } as never);
    await service.completeInstall('oauth-code', createMetaOAuthState(userId, storeId));
    const saved = vi.mocked(repository.upsertConnection).mock.calls[0]![0];
    expect(saved.resetAssets).not.toBe(true);
  });

  it('stores only an encrypted long-lived token after validating Meta token metadata', async () => {
    const { repository, apiService, service } = build();
    const state = createMetaOAuthState(userId, storeId);

    const result = await service.completeInstall('oauth-code', state);

    expect(apiService.exchangeAuthorizationCode).toHaveBeenCalledWith('oauth-code');
    expect(apiService.inspectAccessToken).toHaveBeenCalledWith('long-lived-meta-token');
    expect(repository.upsertConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        storeId,
        metaUserId: 'meta-user-1',
        scopes: requestedScopes,
        apiVersion: 'v26.0',
        accessTokenCiphertext: expect.any(String),
      }),
    );
    const persisted = vi.mocked(repository.upsertConnection).mock.calls[0]?.[0];
    expect(persisted?.accessTokenCiphertext).not.toContain('long-lived-meta-token');
    expect(result).toMatchObject({ storeId, connectionId, metaUserId: 'meta-user-1' });
  });

  it('accepts a base Meta connection when ads_read is granted without optional business/catalog scopes', async () => {
    const { repository, service } = build({ scopes: ['ads_read'] });
    const state = createMetaOAuthState(userId, storeId);

    await expect(service.completeInstall('oauth-code', state)).resolves.toMatchObject({
      storeId,
      connectionId,
      scopes: ['ads_read'],
    });
    expect(repository.upsertConnection).toHaveBeenCalledWith(
      expect.objectContaining({ scopes: ['ads_read'] }),
    );
  });

  it('rejects OAuth completion if ads_read was not granted', async () => {
    const { repository, service } = build({
      scopes: ['business_management', 'catalog_management'],
    });
    const state = createMetaOAuthState(userId, storeId);

    await expect(service.completeInstall('oauth-code', state)).rejects.toMatchObject({
      code: 'META_ADS_READ_REQUIRED',
    });
    expect(repository.upsertConnection).not.toHaveBeenCalled();
  });

  it('uses the stored merchant Meta connection in development', async () => {
    const { repository, service } = build();
    vi.mocked(repository.findConnectionForStore).mockResolvedValue({
      id: connectionId,
      storeId,
      status: 'ACTIVE',
      metaUserId: 'meta-user-1',
      metaBusinessId: 'real-business-id',
      selectedAdAccountIds: ['act-real-account'],
      selectedCatalogIds: ['real-catalog-id'],
      accessTokenCiphertext: encryptSecret('real-meta-token'),
      tokenExpiresAt: new Date(Date.now() + 60 * 60_000),
      scopes: requestedScopes,
      apiVersion: 'v26.0',
      lastSyncedAt: null,
      adAccounts: [],
    } as never);

    env.NODE_ENV = 'development';

    await expect(service.getApiContext(storeId)).resolves.toEqual({
      storeId,
      connectionId,
      accessToken: 'real-meta-token',
      apiVersion: 'v26.0',
      scopes: requestedScopes,
      metaBusinessId: 'real-business-id',
      selectedAdAccountIds: ['act-real-account'],
      selectedCatalogIds: ['real-catalog-id'],
    });
    expect(repository.markConnectionReauthRequired).not.toHaveBeenCalled();
  });

  it('marks an active stored connection for reauthorization when the base ads_read permission is missing', async () => {
    const { repository, service } = build();
    vi.mocked(repository.findConnectionForStore).mockResolvedValue({
      id: connectionId,
      storeId,
      status: 'ACTIVE',
      metaUserId: 'meta-user-1',
      metaBusinessId: null,
      selectedAdAccountIds: [],
      selectedCatalogIds: [],
      accessTokenCiphertext: 'unused',
      tokenExpiresAt: new Date(Date.now() + 60_000),
      scopes: ['business_management', 'catalog_management'],
      apiVersion: 'v26.0',
      lastSyncedAt: null,
      adAccounts: [],
    } as never);

    await expect(service.getApiContext(storeId)).rejects.toMatchObject({
      code: 'META_ADS_READ_REQUIRED',
    });
    expect(repository.markConnectionReauthRequired).toHaveBeenCalledWith(connectionId);
  });

  it('marks an expired stored token for reauthorization before returning it', async () => {
    const { repository, service } = build();
    vi.mocked(repository.findConnectionForStore).mockResolvedValue({
      id: connectionId,
      storeId,
      status: 'ACTIVE',
      metaUserId: 'meta-user-1',
      metaBusinessId: null,
      selectedAdAccountIds: [],
      selectedCatalogIds: [],
      accessTokenCiphertext: 'unused',
      tokenExpiresAt: new Date(Date.now() - 1_000),
      scopes: requestedScopes,
      apiVersion: 'v26.0',
      lastSyncedAt: null,
      adAccounts: [],
    } as never);

    await expect(service.getApiContext(storeId)).rejects.toMatchObject({
      code: 'META_REAUTH_REQUIRED',
    });
    expect(repository.markConnectionReauthRequired).toHaveBeenCalledWith(connectionId);
  });
});
