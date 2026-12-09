import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MetaRepository } from '../../../src/modules/meta/meta.repository.js';
import { MetaApiService } from '../../../src/modules/meta/shared/meta-api.service.js';
import type { MetaApiContext } from '../../../src/modules/meta/meta.types.js';
import { computeMetaAppSecretProof } from '../../../src/modules/meta/meta.utils.js';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const context: MetaApiContext = {
  storeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  connectionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  accessToken: 'meta-user-token',
  apiVersion: 'v26.0',
};

function buildService() {
  const repository = {
    markConnectionReauthRequired: vi.fn().mockResolvedValue(undefined),
  } as unknown as MetaRepository;
  return { repository, service: new MetaApiService(repository) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MetaApiService', () => {
  it('reads video lengths in one multi-id call and leaves a video Meta does not answer for out', async () => {
    const { service } = buildService();
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ vid_1: { id: 'vid_1', length: 28.5 }, vid_2: { id: 'vid_2' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const lengths = await service.getVideoLengths(context, ['vid_1', 'vid_2', 'vid_3', 'vid_1']);

    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(url.pathname).toBe('/v26.0/');
    expect(url.searchParams.get('ids')).toBe('vid_1,vid_2,vid_3');
    expect(url.searchParams.get('fields')).toBe('length');
    expect([...lengths.entries()]).toEqual([['vid_1', 28.5]]);
  });

  it('inspects a foreign-app token with its own app credentials and honors the earliest expiry', async () => {
    const { service } = buildService();
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: {
          app_id: '123456',
          user_id: 'merchant-user',
          is_valid: true,
          scopes: ['ads_read'],
          expires_at: 2_000_000_000,
          data_access_expires_at: 1_900_000_000,
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await service.inspectAccessToken('external-token', {
      appId: '123456',
      appSecret: 'external-secret',
    });
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.searchParams.get('input_token')).toBe('external-token');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer 123456|external-secret',
    );
    expect(result.expiresAt).toEqual(new Date(1_900_000_000_000));
  });

  it('signs external-app Graph requests with that app secret', async () => {
    const { service } = buildService();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: '123' }));
    vi.stubGlobal('fetch', fetchMock);
    await service.requestGraph({ ...context, appSecret: 'external-secret' }, '/me');
    const url = new URL(fetchMock.mock.calls[0]![0] as URL);
    expect(url.searchParams.get('appsecret_proof')).toBe(
      computeMetaAppSecretProof(context.accessToken, 'external-secret'),
    );
  });

  it('does not invalidate the existing connection when a candidate token fails', async () => {
    const { repository, service } = buildService();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonResponse({ error: { message: 'Expired token', code: 190 } }, 400)),
    );
    await expect(
      service.requestGraph({ ...context, connectionId: '' }, '/me'),
    ).rejects.toMatchObject({ code: 'META_REAUTH_REQUIRED' });
    expect(repository.markConnectionReauthRequired).not.toHaveBeenCalled();
  });

  it('exchanges the OAuth code for a long-lived token', async () => {
    const { service } = buildService();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'short-token', token_type: 'bearer', expires_in: 3600 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'long-token', token_type: 'bearer', expires_in: 5_184_000 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(service.exchangeAuthorizationCode('oauth-code')).resolves.toEqual({
      accessToken: 'long-token',
      expiresInSeconds: 5_184_000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const first = new URL(fetchMock.mock.calls[0]?.[0] as URL);
    expect(first.pathname).toBe('/v26.0/oauth/access_token');
    expect(first.searchParams.get('code')).toBe('oauth-code');
    expect(first.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3001/v1/integrations/meta/callback',
    );

    const second = new URL(fetchMock.mock.calls[1]?.[0] as URL);
    expect(second.searchParams.get('grant_type')).toBe('fb_exchange_token');
    expect(second.searchParams.get('fb_exchange_token')).toBe('short-token');
  });

  it('adds bearer authentication and appsecret_proof to server Graph requests', async () => {
    const { service } = buildService();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: '123' }));
    vi.stubGlobal('fetch', fetchMock);

    await service.requestGraph(context, '/me', { fields: 'id' });

    const [rawUrl, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const url = new URL(rawUrl);
    expect(url.pathname).toBe('/v26.0/me');
    expect(url.searchParams.get('fields')).toBe('id');
    expect(url.searchParams.get('appsecret_proof')).toMatch(/^[a-f0-9]{64}$/);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer meta-user-token');
  });

  it('retries a transient Meta rate-limit error but not a successful retry', async () => {
    const { service } = buildService();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              message: 'Application request limit reached',
              type: 'OAuthException',
              code: 4,
              is_transient: true,
            },
          },
          429,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ id: '123' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(service.requestGraph(context, '/me')).resolves.toEqual({ id: '123' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('marks the connection for reauthorization on Meta error code 190', async () => {
    const { repository, service } = buildService();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: {
              message: 'Invalid OAuth access token.',
              type: 'OAuthException',
              code: 190,
            },
          },
          400,
        ),
      ),
    );

    await expect(service.requestGraph(context, '/me')).rejects.toMatchObject({
      code: 'META_REAUTH_REQUIRED',
    });
    expect(repository.markConnectionReauthRequired).toHaveBeenCalledWith(context.connectionId);
  });

  it('discovers and retrieves ad accounts with ads_read without requesting business_management fields', async () => {
    const { service } = buildService();
    const adAccount = {
      id: 'act_123',
      account_id: '123',
      name: 'Read only merchant account',
      account_status: 1,
      currency: 'EGP',
    };
    const fetchMock = vi.fn(async (rawUrl: URL) => {
      const url = new URL(rawUrl);
      // Reproduce Meta's error for the business field with an ads_read-only token.
      if (url.searchParams.get('fields')?.split(',').includes('business')) {
        return jsonResponse(
          {
            error: {
              code: 100,
              message: '(#100) Requires business_management permission to access the field.',
            },
          },
          400,
        );
      }
      return jsonResponse(
        url.pathname === '/v26.0/me/adaccounts'
          ? { data: [adAccount], paging: { cursors: {} } }
          : adAccount,
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(service.listAdAccounts(context)).resolves.toMatchObject([
      { id: 'act_123', name: 'Read only merchant account', business: null },
    ]);
    await expect(service.getAdAccount(context, 'act_123')).resolves.toMatchObject({
      id: 'act_123',
      business: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [rawUrl] of fetchMock.mock.calls) {
      const fields = new URL(rawUrl).searchParams.get('fields')?.split(',');
      expect(fields).not.toContain('business');
    }
  });

  it('paginates accessible ad accounts by cursor and preserves money in minor units', async () => {
    const { service } = buildService();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {
              id: 'act_1',
              account_id: '1',
              name: 'Primary',
              account_status: 1,
              currency: 'USD',
              timezone_name: 'America/New_York',
              timezone_id: 1,
              timezone_offset_hours_utc: -4,
              amount_spent: '12345',
              balance: '500',
              spend_cap: '999999',
              business: { id: 'biz_1', name: 'Business' },
            },
          ],
          paging: { cursors: { after: 'cursor-2' }, next: 'https://graph.facebook.com/next' },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {
              id: 'act_2',
              account_id: '2',
              name: 'Secondary',
              account_status: 1,
              currency: 'EGP',
            },
          ],
          paging: { cursors: {} },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const accounts = await service.listAdAccounts(context);

    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({
      id: 'act_1',
      amountSpentMinor: 12345n,
      balanceMinor: 500n,
      spendCapMinor: 999999n,
    });
    const secondUrl = new URL(fetchMock.mock.calls[1]?.[0] as URL);
    expect(secondUrl.searchParams.get('after')).toBe('cursor-2');
  });
});
