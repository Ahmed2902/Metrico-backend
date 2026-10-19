import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/config/env.js', () => ({
  env: {
    MAKE_HTTP_POC_STORE_ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    MAKE_HTTP_POC_WEBHOOK_URL: 'https://hook.eu1.make.com/abcdefghijklmnopqrstuvwxyz0123456789',
  },
}));

import { makeHttpPocService } from '../../../src/modules/automation/make.http-poc.js';

const allowedStore = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('Make webhook proof of concept', () => {
  it('hides the webhook URL and is disabled outside the explicitly allowed store', () => {
    expect(makeHttpPocService.status(allowedStore)).toEqual({
      available: true,
      mode: 'EXISTING_META_TEST_CONNECTION',
      persistsData: false,
      merchantOAuth: false,
    });
    expect(makeHttpPocService.status('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb').available).toBe(false);
  });

  it('never makes an HTTP request for another store', async () => {
    const request = vi.fn<typeof fetch>();
    await expect(makeHttpPocService.run('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', request))
      .rejects.toMatchObject({ code: 'MAKE_HTTP_POC_DISABLED' });
    expect(request).not.toHaveBeenCalled();
  });

  it('posts an empty, fixed payload and presents only report metrics', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([{
      report: {
        account_id: '123', date_start: '2026-10-18', campaign_name: 'Test Campaign',
        spend: '12.50', impressions: '300', clicks: '10',
        email: 'must-not-leak@example.com',
      },
    }]), { status: 200 }));
    const result = await makeHttpPocService.run(allowedStore, request);
    expect(result.count).toBe(1);
    expect(result.insights[0]).toMatchObject({
      accountId: '123', spend: '12.50', impressions: '300', clicks: '10',
    });
    expect(JSON.stringify(result)).not.toContain('must-not-leak');
    expect(request).toHaveBeenCalledWith(
      new URL('https://hook.eu1.make.com/abcdefghijklmnopqrstuvwxyz0123456789'),
      expect.objectContaining({ method: 'POST', redirect: 'error', body: '{}' }),
    );
  });

  it('does not treat a generic Make acknowledgement as an Insights report', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('Accepted', { status: 200 }));
    await expect(makeHttpPocService.run(allowedStore, request))
      .rejects.toMatchObject({ code: 'MAKE_HTTP_POC_BAD_RESPONSE' });
  });

  it('allows valid empty report arrays without manufacturing zero spend', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('[]', { status: 200 }),
    );
    const result = await makeHttpPocService.run(allowedStore, request);
    expect(result).toMatchObject({ count: 0, insights: [], persistsData: false });
  });
});
