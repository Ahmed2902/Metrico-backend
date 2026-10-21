import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  parseAuthorization,
  parseLinkedAccounts,
  WindsorClient,
} from '../../../src/modules/automation/windsor.client.js';
import { prisma } from '../../../src/lib/prisma.js';
import { WindsorMetaService } from '../../../src/modules/automation/windsor.service.js';

const token = 'a-merchant-specific-authorization-token';
afterEach(() => vi.restoreAllMocks());

describe('Windsor merchant boundaries', () => {
  it('does not recreate a session when Shopify is uninstalled during authorization', async () => {
    const service = new WindsorMetaService();
    vi.spyOn(service, 'requireAccess').mockResolvedValue();
    vi.spyOn(service, 'client').mockReturnValue({
      authorize: async () => ({ url: `https://onboard.windsor.ai/?access_token=${token}`, token }),
    } as WindsorClient);
    const upsert = vi.fn();
    vi.spyOn(prisma, '$transaction').mockImplementation(
      async (run) =>
        (run as (tx: unknown) => Promise<unknown>)({
          $queryRaw: async () => [],
          windsorMetaConnection: { upsert },
        }) as never,
    );
    await expect(service.authorize('store-a')).rejects.toMatchObject({
      code: 'SHOPIFY_INSTALL_REQUIRED',
    });
    expect(upsert).not.toHaveBeenCalled();
  });
  it('accepts only a Windsor HTTPS link with a correlation token', () => {
    expect(
      parseAuthorization({ url: `https://onboard.windsor.ai/token-login?access_token=${token}` })
        .token,
    ).toBe(token);
    for (const url of [
      `https://evil.test/?access_token=${token}`,
      `https://onboard.windsor.ai.evil.test/?access_token=${token}`,
      `http://onboard.windsor.ai/?access_token=${token}`,
      'https://onboard.windsor.ai/connect',
    ])
      expect(() => parseAuthorization({ url })).toThrow();
  });
  it('never assigns accounts from another link or an uncorrelated global list', () => {
    const linked = {
      datasource: 'facebook_ads',
      account_id: 'act_111',
      account_name: 'Merchant',
      access_token: token,
    };
    expect(parseLinkedAccounts([linked], token)).toEqual([{ id: '111', name: 'Merchant' }]);
    expect(() =>
      parseLinkedAccounts([{ ...linked, access_token: 'another-merchant' }], token),
    ).toThrow();
    expect(() => parseLinkedAccounts([{ account_id: '111' }], token)).toThrow();
    expect(parseLinkedAccounts([], token)).toEqual([]);
  });
  it('accepts omitted token echoes only after checking the provider token filter', async () => {
    const linked = {
      datasource: 'facebook_ads',
      account_id: 'act_111',
      account_name: 'Merchant',
      co_user_member_name: 'A display name, not an identity',
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [linked] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] })));
    expect(() => parseLinkedAccounts([linked], token)).toThrow();
    await expect(
      new WindsorClient('operator-secret-key', request).linkedAccounts(token),
    ).resolves.toEqual([{ id: '111', name: 'Merchant' }]);
    expect(request).toHaveBeenCalledTimes(2);
    const urls = request.mock.calls.map(([url]) => new URL(String(url)));
    for (const url of urls) {
      expect(url.origin).toBe('https://onboard.windsor.ai');
      expect(url.pathname).toBe('/api/team/co-user-linked-accounts/');
      expect(url.searchParams.get('api_key')).toBe('operator-secret-key');
    }
    expect(urls[0]!.searchParams.get('access_token')).toBe(token);
    expect(urls[1]!.searchParams.get('access_token')).toMatch(/^[a-f0-9]{64}$/);
    expect(urls[1]!.searchParams.get('access_token')).not.toBe(token);
  });
  it('rejects omitted echoes when Windsor ignores the token filter', async () => {
    const linked = { datasource: 'facebook_ads', account_id: '111' };
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify([linked])));
    await expect(
      new WindsorClient('operator-key', request).linkedAccounts(token),
    ).rejects.toMatchObject({ code: 'WINDSOR_LINK_MISMATCH' });
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('rejects explicit token mismatches even among rows with missing echoes', async () => {
    const linked = { datasource: 'facebook_ads', account_id: '111' };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          JSON.stringify([
            linked,
            { ...linked, account_id: '222', access_token: 'another-merchant' },
          ]),
        ),
      );
    await expect(
      new WindsorClient('operator-key', request).linkedAccounts(token),
    ).rejects.toMatchObject({ code: 'WINDSOR_LINK_MISMATCH' });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('does not probe empty responses or exact token echoes', async () => {
    for (const rows of [
      [],
      [{ datasource: 'facebook_ads', account_id: '111', access_token: token }],
    ]) {
      const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(rows)));
      await new WindsorClient('operator-key', request).linkedAccounts(token);
      expect(request).toHaveBeenCalledTimes(1);
    }
  });
  it('keeps merchant lists separate when neither response echoes its token', async () => {
    const otherToken = 'a-second-merchant-authorization-token';
    const request = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const requested = new URL(String(input)).searchParams.get('access_token');
      const id = requested === token ? '111' : requested === otherToken ? '222' : null;
      return new Response(
        JSON.stringify(id ? [{ datasource: 'facebook_ads', account_id: id }] : []),
      );
    });
    const client = new WindsorClient('operator-key', request);
    await expect(client.linkedAccounts(token)).resolves.toEqual([{ id: '111', name: '111' }]);
    await expect(client.linkedAccounts(otherToken)).resolves.toEqual([{ id: '222', name: '222' }]);
  });
  it('rejects account selection not granted to the authenticated store', async () => {
    const service = new WindsorMetaService();
    vi.spyOn(service, 'requireAccess').mockResolvedValue();
    vi.spyOn(prisma.windsorMetaConnection, 'findUnique').mockResolvedValue({
      storeId: 'store-a',
      authorizedAt: new Date(),
      accounts: [{ id: '111', name: 'A' }],
    } as never);
    const update = vi.spyOn(prisma.windsorMetaConnection, 'updateMany');
    await expect(service.select('store-a', '222')).rejects.toMatchObject({
      code: 'WINDSOR_ACCOUNT_NOT_AUTHORIZED',
    });
    expect(update).not.toHaveBeenCalled();
  });
  it('returns a credential-free connection status', async () => {
    vi.spyOn(prisma.windsorMetaConnection, 'findUnique').mockResolvedValue({
      accountId: '111',
      authorizedAt: new Date(),
      authorizationTokenCiphertext: 'encrypted-secret',
      authorizationTokenHash: 'secret-hash',
      accounts: [],
      reportingEnabled: true,
    } as never);
    const result = await new WindsorMetaService().status('store-a');
    expect(JSON.stringify(result)).not.toMatch(/encrypted-secret|secret-hash|authorizationToken/);
    expect(result.capiSupported).toBe(false);
  });
});
