import { describe, expect, it, vi } from 'vitest';

import { OrderAttributionService } from '../../../src/modules/pixel/attribution/order-attribution.service.js';
import type { StoredTouch } from '../../../src/modules/pixel/attribution/order-attribution.model.js';
import type { OrderAttributionResult, VersionReason } from '../../../src/modules/pixel/attribution/order-attribution.model.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const orderId = '22222222-2222-4222-8222-222222222222';
const placed = new Date('2026-03-10T12:00:00.000Z');
let clock = new Date('2026-03-10T12:30:00.000Z');

const t = (over: Partial<StoredTouch> = {}): StoredTouch => ({
  sessionId: 's1', ordinal: 1, eventAt: new Date('2026-03-09T10:00:00.000Z'), source: 'META',
  acquisitionChannel: 'PAID_SOCIAL', acquisitionProvider: 'META', acquisitionBasis: 'CLICK_ID', acquisitionPaid: true,
  utmSource: 'meta', utmMedium: 'paid', utmCampaign: 'spring',
  metaClickId: 'fb.SECRET', googleClickId: null, googleBraidedClickId: null, googleWebBraidedClickId: null, tiktokClickId: null,
  metaCampaignExternalId: null, metaAdSetExternalId: null, metaAdExternalId: null,
  tiktokCampaignExternalId: null, tiktokAdGroupExternalId: null, tiktokAdExternalId: null, ...over,
});

/** An in-memory stand-in for the repository, holding the versions the way the table does. */
function memory(touches: StoredTouch[]) {
  const rows: Array<{ id: string; version: number; reason: string; computedAt: Date; supersededAt: Date | null; result: OrderAttributionResult }> = [];
  const repo = {
    touches,
    rows,
    findOrder: vi.fn(async (_s: string, id: string) => (id === orderId ? { id, placedAt: placed } : null)),
    linkedVisitorIds: vi.fn(async () => ({ sessionIds: ['s1'], visitorIds: ['v1'] })),
    touchesFor: vi.fn(async () => repo.touches),
    linkedOrdersOfVisitor: vi.fn(async () => [{ id: orderId, placedAt: placed }]),
    latestVersion: vi.fn(async () => rows.at(-1) ?? null),
    versions: vi.fn(async () => [...rows]),
    appendVersion: vi.fn(async (_s: string, _o: string, expectedPrevious: number, result: OrderAttributionResult, reason: VersionReason, now: Date) => {
      if (rows.some((r) => r.version === expectedPrevious + 1)) return null;
      for (const r of rows) if (r.version === expectedPrevious) r.supersededAt = now;
      const row = { id: `row-${expectedPrevious + 1}`, version: expectedPrevious + 1, reason, computedAt: now, supersededAt: null, result };
      rows.push(row);
      return row;
    }),
  };
  return repo;
}

const service = (repo: ReturnType<typeof memory>) => new OrderAttributionService(repo as never, () => clock, 7);

describe('OrderAttributionService', () => {
  it('writes version 1 as INITIAL and does nothing when the evidence has not changed', async () => {
    const repo = memory([t()]);
    const s = service(repo);
    expect(await s.recompute(storeId, orderId)).toMatchObject({ outcome: 'WRITTEN', version: 1 });
    expect(repo.rows[0]).toMatchObject({ reason: 'INITIAL', supersededAt: null });
    expect(await s.recompute(storeId, orderId)).toMatchObject({ outcome: 'UNCHANGED', version: 1 });
    expect(repo.rows).toHaveLength(1);
  });

  it('a late touch writes version 2, marks version 1 superseded and keeps its result', async () => {
    const repo = memory([t()]);
    const s = service(repo);
    await s.recompute(storeId, orderId);
    clock = new Date('2026-03-10T14:00:00.000Z');
    // A delayed batch brings a later Google touch, which should now win.
    repo.touches = [t(), t({ sessionId: 's2', eventAt: new Date('2026-03-10T09:00:00.000Z'), acquisitionChannel: 'PAID_SEARCH', acquisitionProvider: 'GOOGLE', source: 'GOOGLE', metaClickId: null, googleClickId: 'gclid-SECRET' })];
    expect(await s.recompute(storeId, orderId)).toMatchObject({ outcome: 'WRITTEN', version: 2 });
    expect(repo.rows).toHaveLength(2);
    expect(repo.rows[0]).toMatchObject({ version: 1, supersededAt: clock });
    expect(repo.rows[0]!.result).toMatchObject({ channel: 'PAID_SOCIAL', state: 'ATTRIBUTED' });
    expect(repo.rows[1]).toMatchObject({ version: 2, reason: 'LATE_TOUCH', supersededAt: null });
    expect(repo.rows[1]!.result).toMatchObject({ channel: 'PAID_SEARCH', provider: 'GOOGLE' });
    expect(JSON.stringify(repo.rows)).not.toContain('SECRET');
  });

  it('read() returns the current version, the earlier ones, and the first-party label', async () => {
    const repo = memory([t()]);
    const s = service(repo);
    await s.recompute(storeId, orderId);
    repo.touches = [...repo.touches, t({ sessionId: 's2', eventAt: new Date('2026-03-10T09:00:00.000Z'), acquisitionChannel: 'EMAIL', acquisitionProvider: 'KLAVIYO' })];
    await s.recompute(storeId, orderId);
    const out = await s.read(storeId, orderId);
    expect(out).toMatchObject({ source: 'METRICO_FIRST_PARTY', state: 'RECORDED', providerReported: { included: false } });
    expect(out.current).toMatchObject({ version: 2, channel: 'EMAIL' });
    expect(out.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(out.versions[1]!.supersededAt).not.toBeNull();
    const none = await service(memory([])).read(storeId, orderId);
    expect(none).toMatchObject({ state: 'NOT_RECORDED', current: null });
    await expect(s.read(storeId, '99999999-9999-4999-8999-999999999999')).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
  });

  it('writes nothing for an order with no linked session and no touches, and survives a lost race', async () => {
    const empty = memory([]);
    empty.linkedVisitorIds.mockResolvedValue({ sessionIds: [], visitorIds: [] });
    expect(await service(empty).recompute(storeId, orderId)).toMatchObject({ outcome: 'UNCHANGED', version: null });
    expect(empty.rows).toHaveLength(0);

    const raced = memory([t()]);
    raced.appendVersion.mockResolvedValueOnce(null);
    expect(await service(raced).recompute(storeId, orderId)).toMatchObject({ outcome: 'RACED' });
  });

  it('recomputeForSession covers the session order and the visitor orders once, and never throws', async () => {
    const repo = memory([t()]);
    const s = service(repo);
    const out = await s.recomputeForSession(storeId, { visitorId: 'v1', orderId, startedAt: new Date('2026-03-09T09:00:00.000Z'), endedAt: new Date('2026-03-09T09:30:00.000Z') });
    expect(out).toHaveLength(1);
    expect(repo.linkedOrdersOfVisitor).toHaveBeenCalledWith(storeId, 'v1', expect.any(Date), new Date('2026-03-16T09:30:00.000Z'));
    repo.linkedVisitorIds.mockRejectedValueOnce(new Error('db down'));
    const failed = await service(repo).recomputeForSession(storeId, { visitorId: null, orderId, startedAt: placed, endedAt: placed });
    expect(failed).toEqual([{ orderId, outcome: 'RACED', version: null }]);
  });
});
