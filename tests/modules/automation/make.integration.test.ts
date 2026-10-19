import { describe, expect, it, vi } from 'vitest';
import { MakeClient } from '../../../src/modules/automation/make.client.js';
import { makeTemplate, verifyBlueprint } from '../../../src/modules/automation/make.blueprints.js';
import { parseMakeReports } from '../../../src/modules/automation/make.reports.js';
import {
  assertMakeAcknowledgement,
  makeCapiPayload,
} from '../../../src/modules/automation/make.capi.js';
import type { DeliveryClaim } from '../../../src/modules/conversion-delivery/conversion-delivery.types.js';

function bound(kind: 'insights' | 'capi', account = 'act_111', pixel = '222') {
  const blueprint = makeTemplate(kind).blueprint;
  for (const m of blueprint.flow)
    if (m.module.startsWith('facebook-')) {
      m.parameters = { __IMTCONN__: kind === 'insights' ? 11 : 22 };
      Object.assign(
        m.mapper!,
        kind === 'insights' ? { adAccount: account, business: '333' } : { pixelId: pixel },
      );
    }
  return blueprint;
}
const report = (extra = {}) => ({
  account_id: '111',
  account_name: 'Merchant A',
  account_currency: 'EGP',
  date_start: '2026-10-18',
  date_stop: '2026-10-18',
  spend: '12.50',
  impressions: '100',
  clicks: '3',
  ...extra,
});
describe('merchant-owned Make templates', () => {
  it('contains no shared connection, ad account, pixel, API token or merchant default', () => {
    for (const kind of ['insights', 'capi'] as const) {
      const template = makeTemplate(kind);
      expect(JSON.stringify(template)).not.toMatch(
        /12094652|12095700|2643291656090778|2078088172827576|2085168452105939/,
      );
      expect(() => verifyBlueprint(kind, template.blueprint)).toThrow(/Authorize your own/);
      expect(template.scheduling).toEqual({ type: 'on-demand' });
    }
  });
  it('verifies independent merchant assets without altering template mappings', () => {
    expect(verifyBlueprint('insights', bound('insights'))).toMatchObject({
      accountId: 'act_111',
      connectionId: 11,
    });
    expect(verifyBlueprint('insights', bound('insights', 'act_999'))).toMatchObject({
      accountId: 'act_999',
    });
    expect(verifyBlueprint('capi', bound('capi'))).toMatchObject({
      pixelId: '222',
      connectionId: 22,
    });
  });
  it('rejects cross-account reports, extra modules and tampered CAPI event mappings', () => {
    const reports = bound('insights');
    reports.flow[3]!.mapper!.adAccount = 'act_999';
    expect(() => verifyBlueprint('insights', reports)).toThrow(/same Meta business/);
    const capi = bound('capi');
    capi.flow[1]!.mapper!.data = [{ event_id: 'fixed-id' }];
    expect(() => verifyBlueprint('capi', capi)).toThrow(/mapping differs/);
    const extra = bound('capi');
    extra.flow.push({ id: 9, module: 'http:ActionSendData', version: 3 });
    expect(() => verifyBlueprint('capi', extra)).toThrow(/exactly the modules/);
  });
});
describe('Make API transport', () => {
  it('uses only the selected fixed Make host, Token auth, no redirects and one responsive run', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ status: 1, outputs: { event_id: 'stable', events_received: 1 } }),
        ),
      );
    const client = new MakeClient('eu2', 'private-token', request);
    await client.run(13, { event_id: 'stable' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      'https://eu2.make.com/api/v2/scenarios/13/run',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        headers: expect.objectContaining({ Authorization: 'Token private-token' }),
        body: JSON.stringify({ data: { event_id: 'stable' }, responsive: true }),
      }),
    );
    await expect(client.call('//attacker.example/secret')).rejects.toThrow(/Unsupported/);
    expect(() => new MakeClient('attacker.example' as 'eu1', 'token')).toThrow();
  });
  it('never treats HTTP 200 without success and matching outputs as a delivery', async () => {
    for (const body of [{ status: 3, outputs: {} }, { status: 1 }, { status: 1, outputs: {} }]) {
      const client = new MakeClient(
        'us1',
        'token',
        vi.fn().mockResolvedValue(new Response(JSON.stringify(body))),
      );
      await expect(client.run(1, {})).rejects.toThrow();
    }
    expect(() =>
      assertMakeAcknowledgement({ event_id: 'other-merchant', events_received: 1 }, 'stable'),
    ).toThrow(/matching Meta acknowledgement/);
    expect(() =>
      assertMakeAcknowledgement({ event_id: 'stable', events_received: 0 }, 'stable'),
    ).toThrow();
  });
  it('does not echo remote error bodies or retry an uncertain execution', async () => {
    const request = vi
      .fn()
      .mockResolvedValue(new Response('private-token customer@example.test', { status: 429 }));
    await expect(new MakeClient('us2', 'private-token', request).run(1, {})).rejects.toThrow(
      /usage allowance/,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });
});
describe('efficient complete report snapshots', () => {
  it('keeps native hierarchy, action/value/video data and unknown fields unknown', () => {
    const rows = parseMakeReports(
      {
        account_reports: [{ report: report({ reach: '70' }) }],
        ad_reports: [
          {
            report: report({
              ad_id: '444',
              campaign_id: '555',
              adset_id: '666',
              actions: [{ action_type: 'purchase', value: '2' }],
              action_values: [{ action_type: 'purchase', value: '123.5' }],
              video_p50_watched_actions: [{ action_type: 'video_view', value: '40' }],
              access_token: 'must-not-persist',
            }),
          },
        ],
      },
      'act_111',
      new Date('2026-10-19'),
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]!.metrics).toMatchObject({
      ad_id: '444',
      actions: [{ action_type: 'purchase', value: '2' }],
      video_p50_watched_actions: [{ action_type: 'video_view', value: '40' }],
    });
    expect(rows[1]!.metrics).not.toHaveProperty('access_token');
    expect(rows[1]!.metrics).not.toHaveProperty('reach');
    expect(rows[0]!.metrics.reach).toBe('70');
  });
  it('accepts empty successful reports without synthesizing zero rows', () => {
    expect(parseMakeReports({ account_reports: [], ad_reports: [] }, 'act_111')).toEqual([]);
    expect(() => parseMakeReports({ account_reports: [] }, 'act_111')).toThrow(
      /both daily report arrays/,
    );
  });
  it('rejects wrong tenants, duplicate days, invalid windows, and capped/partial data', () => {
    expect(() =>
      parseMakeReports(
        { account_reports: [report()], ad_reports: [] },
        'act_999',
        new Date('2026-10-19'),
      ),
    ).toThrow(/differs/);
    expect(() =>
      parseMakeReports(
        { account_reports: [report(), report()], ad_reports: [] },
        'act_111',
        new Date('2026-10-19'),
      ),
    ).toThrow(/duplicate/);
    expect(() =>
      parseMakeReports({ account_reports: Array(1000).fill(report()), ad_reports: [] }, 'act_111'),
    ).toThrow(/safety cap/);
    expect(() =>
      parseMakeReports(
        { account_reports: [report({ date_stop: '2026-10-19' })], ad_reports: [] },
        'act_111',
        new Date('2026-10-19'),
      ),
    ).toThrow(/one valid/);
  });
});
it('preserves CAPI identity/time/browser matching while excluding unverified customer hashing', () => {
  const claim = {
    eventName: 'PAGE_VIEW',
    eventKey: 'metrico:merchant-a:event-1',
    eventAt: new Date('2026-10-19T10:00:00Z'),
    eventSourceUrl: 'https://shop.test/products/a',
    clickId: 'click',
    attributionEventAt: new Date('2026-10-19T09:00:00Z'),
    match: {
      userAgent: 'Browser/1',
      fbp: 'fb.1.1792396800000.123',
      meta: { em: ['a'.repeat(64)], ph: ['b'.repeat(64)] },
    },
  } as unknown as DeliveryClaim;
  const payload = makeCapiPayload(claim);
  expect(payload).toMatchObject({
    event_id: claim.eventKey,
    event_time: claim.eventAt.toISOString(),
    event_name: 'PageView',
    mode: 'LIVE',
    advertising_permitted: true,
  });
  expect(payload.user_data).toMatchObject({
    client_user_agent: 'Browser/1',
    fbp: claim.match!.fbp,
    fbc: expect.stringContaining('.click'),
  });
  expect(payload.user_data).not.toHaveProperty('em');
  expect(payload.user_data).not.toHaveProperty('ph');
  expect(makeCapiPayload(claim).event_id).toBe(payload.event_id);
});
