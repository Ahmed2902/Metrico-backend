import { afterEach, describe, expect, it, vi } from 'vitest';
const budget = vi.hoisted(() => ({
  assertAdmitted: vi.fn().mockResolvedValue(undefined),
  record: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/modules/usage-budget/usage-budget.service.js', () => ({
  usageBudgetService: budget,
}));

import { GoogleAdsApiService } from '../../../src/modules/google-ads/shared/google-ads-api.service.js';

afterEach(() => {
  vi.unstubAllGlobals();
  budget.assertAdmitted.mockClear();
  budget.record.mockClear();
});

describe('Google Ads API transport', () => {
  it('admits and meters every search page against the store budget', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ campaign: { id: '1' } }], nextPageToken: 'n' }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ campaign: { id: '2' } }] }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await new GoogleAdsApiService().search({
      accessToken: 't',
      apiVersion: 'v25',
      customerId: '1234567890',
      query: 'SELECT campaign.id FROM campaign',
      storeId: 'store-1',
    });

    expect(budget.assertAdmitted).toHaveBeenCalledTimes(2);
    expect(budget.assertAdmitted).toHaveBeenCalledWith('store-1', 'GOOGLE_ADS');
    expect(budget.record).toHaveBeenCalledTimes(2);
    expect(budget.record).toHaveBeenCalledWith('store-1', 'GOOGLE_ADS', expect.any(String));
  });

  it('does not call the provider when the store budget is paused', async () => {
    budget.assertAdmitted.mockRejectedValueOnce(new Error('paused'));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new GoogleAdsApiService().search({
        accessToken: 't',
        apiVersion: 'v25',
        customerId: '1234567890',
        query: 'SELECT campaign.id FROM campaign',
        storeId: 'store-1',
      }),
    ).rejects.toThrow('paused');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips metering when no store is supplied', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [] }), { status: 200 })),
    );
    await new GoogleAdsApiService().search({
      accessToken: 't',
      apiVersion: 'v25',
      customerId: '1234567890',
      query: 'SELECT campaign.id FROM campaign',
    });
    expect(budget.assertAdmitted).not.toHaveBeenCalled();
    expect(budget.record).not.toHaveBeenCalled();
  });

  it('uses v25 fixed-size search pagination and required Google Ads headers', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ results: [{ campaign: { id: '1' } }], nextPageToken: 'next' }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ campaign: { id: '2' } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const rows = await new GoogleAdsApiService().search({
      accessToken: 'access-token',
      apiVersion: 'v25',
      customerId: '123-456-7890',
      loginCustomerId: '999-888-7777',
      query: 'SELECT campaign.id FROM campaign',
    });

    expect(rows).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = fetchMock.mock.calls[0]![1] as RequestInit;
    const second = fetchMock.mock.calls[1]![1] as RequestInit;
    expect(JSON.parse(String(first.body))).toEqual({ query: 'SELECT campaign.id FROM campaign' });
    expect(JSON.parse(String(second.body))).toEqual({
      query: 'SELECT campaign.id FROM campaign',
      pageToken: 'next',
    });
    expect(first.headers).toMatchObject({
      authorization: 'Bearer access-token',
      'login-customer-id': '9998887777',
    });
    expect(first.headers).not.toHaveProperty('developer-token');
    expect(first.signal).toBeInstanceOf(AbortSignal);
  });

  it('discovers accounts with OAuth alone, without a developer token or manager header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ resourceNames: ['customers/1234567890'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new GoogleAdsApiService().listAccessibleCustomers('access-token', 'v25'),
    ).resolves.toEqual(['1234567890']);

    const request = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(request.headers).toMatchObject({
      authorization: 'Bearer access-token',
    });
    expect(request.headers).not.toHaveProperty('login-customer-id');
    expect(request.headers).not.toHaveProperty('developer-token');
  });

  it('does not collapse Cloud-project API authorization failures into OAuth reauth', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              details: [
                {
                  errors: [
                    {
                      errorCode: {
                        authorizationError: 'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION',
                      },
                    },
                  ],
                },
              ],
            },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    await expect(
      new GoogleAdsApiService().listAccessibleCustomers('access-token', 'v25'),
    ).rejects.toMatchObject({
      code: 'GOOGLE_ADS_API_ACCESS_NOT_APPROVED',
      statusCode: 403,
    });
  });

  it('maps an expired bearer credential to reauthorization', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    await expect(
      new GoogleAdsApiService().listAccessibleCustomers('expired-token', 'v25'),
    ).rejects.toMatchObject({ code: 'GOOGLE_ADS_REAUTH_REQUIRED', statusCode: 401 });
  });
});
