import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/config/env.js', () => ({
  env: {
    MAKE_HTTP_POC_STORE_ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    MAKE_HTTP_POC_WEBHOOK_URL: 'https://hook.eu1.make.com/abcdefghijklmnopqrstuvwxyz0123456789',
    MAKE_HTTP_POC_ACCOUNT_A_ID: 'act_2643291656090778',
    MAKE_HTTP_POC_ACCOUNT_B_ID: 'act_2288403371955039',
  },
}));

import { makeHttpPocService } from '../../../src/modules/automation/make.http-poc.js';

const store = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherStore = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const A = '2643291656090778';
const B = '2288403371955039';

const report = (selected: 'A' | 'B', accountId: string) => JSON.stringify({
  selected,
  accountId,
  reports: [{
    report: {
      account_id: accountId, date_start: '2026-10-18',
      campaign_name: 'Test Campaign', spend: '12.50',
      impressions: '300', clicks: '10',
      email: 'must-not-leak@example.com',
    },
  }],
});

describe('Make two-account HTTP proof of concept', () => {
  it('publishes only fixed test slots without the webhook URL', () => {
    const status = makeHttpPocService.status(store);
    expect(status).toMatchObject({
      available: true,
      mode: 'TWO_FIXED_META_TEST_CONNECTIONS',
      persistsData: false,
      merchantOAuth: false,
      accounts: {
        A: { ready: true, accountId: A },
        B: { ready: true, accountId: B },
      },
    });
    expect(JSON.stringify(status)).not.toContain('hook.eu1.make.com');
    expect(makeHttpPocService.status(otherStore).available).toBe(false);
  });

  it('does not call Make for a different Shopify store', async () => {
    const request = vi.fn<typeof fetch>();
    await expect(makeHttpPocService.run(otherStore, 'B', request))
      .rejects.toMatchObject({ code: 'MAKE_HTTP_POC_DISABLED' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([['A', A], ['B', B]] as const)(
    'routes selected %s to the correct Make branch and verifies Meta rows',
    async (selected, accountId) => {
      const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(report(selected, accountId), { status: 200 }));
      const result = await makeHttpPocService.run(store, selected, request);
      expect(result).toMatchObject({
        selected, accountId, count: 1, verifiedWithRows: true,
        persistsData: false,
      });
      expect(JSON.stringify(result)).not.toContain('must-not-leak');
      expect(request).toHaveBeenCalledWith(
        new URL('https://hook.eu1.make.com/abcdefghijklmnopqrstuvwxyz0123456789'),
        expect.objectContaining({
          method: 'POST', redirect: 'error', body: JSON.stringify({ account: selected }),
        }),
      );
    },
  );

  it('rejects a Make branch that responds with the wrong selector or ad account', async () => {
    const wrongBranch = vi.fn<typeof fetch>().mockResolvedValue(new Response(report('A', A), { status: 200 }));
    await expect(makeHttpPocService.run(store, 'B', wrongBranch))
      .rejects.toMatchObject({ code: 'MAKE_HTTP_POC_ACCOUNT_MISMATCH' });
    const wrongRow = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      selected: 'B', accountId: B, reports: [{ report: { account_id: A } }],
    }), { status: 200 }));
    await expect(makeHttpPocService.run(store, 'B', wrongRow))
      .rejects.toMatchObject({ code: 'MAKE_HTTP_POC_ACCOUNT_MISMATCH' });
    const wrongHeader = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      selected: 'B', accountId: A, reports: [],
    }), { status: 200 }));
    await expect(makeHttpPocService.run(store, 'B', wrongHeader))
      .rejects.toMatchObject({ code: 'MAKE_HTTP_POC_ACCOUNT_MISMATCH' });
  });

  it('does not treat Make HTTP acknowledgements as report data', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('Accepted', { status: 200 }));
    await expect(makeHttpPocService.run(store, 'A', request))
      .rejects.toMatchObject({ code: 'MAKE_HTTP_POC_ACCOUNT_MISMATCH' });
  });

  it('recognizes empty reports without calling them verified Meta observations', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ selected: 'A', accountId: A, reports: [] }), { status: 200 }),
    );
    const result = await makeHttpPocService.run(store, 'A', request);
    expect(result).toMatchObject({ count: 0, insights: [], verifiedWithRows: false });
  });
});
