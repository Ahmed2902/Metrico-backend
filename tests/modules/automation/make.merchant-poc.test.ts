import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/config/env.js', () => ({
  env: {
    MAKE_HTTP_POC_STORE_ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    MAKE_MERCHANT_POC_TEAM_ID: 3246753,
    MAKE_MERCHANT_POC_API_TOKEN: 'test-make-api-token-very-long',
    JWT_ACCESS_SECRET: 's'.repeat(40),
  },
}));
import { makeMerchantPocService, merchantPocInput } from '../../../src/modules/automation/make.merchant-poc.js';

const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const recipient = { name: 'Second Test Merchant', email: 'other-merchant@example.com' };
const requestId = '550e8400-e29b-41d4-a716-446655440000';

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('Make isolated separate merchant authorization experiment', () => {
  it('does not expose Make credentials and is never enabled for other stores', () => {
    expect(makeMerchantPocService.status(storeId)).toEqual({
      configured: true,
      method: 'MAKE_CREDENTIAL_REQUESTS',
      requiresMakeLogin: true,
      needsPartnerOrEnterprise: true,
      attachesToMetrico: false,
    });
    expect(makeMerchantPocService.status('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb').configured).toBe(false);
  });

  it('rejects unauthorized store before any invitation is created', async () => {
    const request = vi.fn<typeof fetch>();
    await expect(makeMerchantPocService.create('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', recipient, request))
      .rejects.toMatchObject({ code: 'MAKE_MERCHANT_POC_DISABLED' });
    expect(request).not.toHaveBeenCalled();
  });

  it('only accepts strictly validated test recipient information', () => {
    expect(merchantPocInput.parse(recipient)).toEqual(recipient);
    expect(() => merchantPocInput.parse({ ...recipient, teamId: 999 })).toThrow();
    expect(() => merchantPocInput.parse({ name: 'X', email: 'not an email' })).toThrow();
  });

  it('requests Facebook Insights credentials for the independently invited account', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response({
      request: { id: requestId, status: 'pending' },
      publicUri: 'https://eu1.make.com/credence/3246753/' + requestId,
    }));
    const created = await makeMerchantPocService.create(storeId, recipient, request);
    expect(created).toMatchObject({
      status: 'pending',
      requiresMakeLogin: true,
      attachesToMetrico: false,
    });
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe('https://eu1.make.com/api/v2/credential-requests/requests/v2');
    const payload = JSON.parse(String(options?.body));
    expect(payload.provider).toEqual({ newUser: recipient });
    expect(payload.credentials).toEqual([{
      appName: 'facebook-insights',
      appModules: ['GetAdAccountInsights'],
      appVersion: 1,
    }]);
    expect(String(options?.body)).not.toContain('12094652');
    expect(created.receipt).not.toContain(recipient.email);

    const statusRequest = vi.fn<typeof fetch>().mockResolvedValue(response({
      request: { id: requestId, status: 'authorized' },
    }));
    const checked = await makeMerchantPocService.check(storeId, created.receipt, statusRequest);
    expect(checked).toMatchObject({
      status: 'authorized', authorizedInMake: true, connectedToMetrico: false,
    });
    await expect(makeMerchantPocService.check('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', created.receipt, statusRequest))
      .rejects.toMatchObject({ code: 'MAKE_MERCHANT_POC_DISABLED' });
    await expect(makeMerchantPocService.check(storeId, created.receipt + 'tampered', statusRequest))
      .rejects.toMatchObject({ code: 'MAKE_POC_RECEIPT' });
  });

  it('does not follow an attacker-controlled authorization URL', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response({
      request: { id: requestId }, publicUri: 'https://malicious.example/credence/steal',
    }));
    await expect(makeMerchantPocService.create(storeId, recipient, request))
      .rejects.toMatchObject({ code: 'MAKE_POC_CREATE_RESPONSE' });
  });

  it('surfaces Make account eligibility errors without leaking response bodies', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ token: 'must-not-leak' }), { status: 403 }),
    );
    await expect(makeMerchantPocService.create(storeId, recipient, request))
      .rejects.toMatchObject({ code: 'MAKE_CREDENTIAL_REQUESTS_UNAVAILABLE' });
  });
});
