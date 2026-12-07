import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../../src/lib/prisma.js';
import { buildDefaultFindingRegistry } from '../../../../src/modules/intelligence/findings/default-registry.js';
import { FindingsRepository } from '../../../../src/modules/intelligence/findings/findings.repository.js';
import { FindingsService } from '../../../../src/modules/intelligence/findings/findings.service.js';
import type { RecommendationDraft } from '../../../../src/modules/intelligence/intelligence.types.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
let clock = new Date('2026-12-01T10:00:00.000Z');

function draft(overrides: Partial<RecommendationDraft> = {}): RecommendationDraft & { priority: number } {
  return {
    ruleId: 'creative_fatigue_symptoms', ruleVersion: '2', category: 'CREATIVE_FATIGUE', severity: 'MEDIUM', entityType: 'CREATIVE', entityId: 'cr-1', externalEntityId: 'meta-cr-1',
    title: 'Creative shows historical fatigue symptoms', summary: 'Repeat exposure rose.', suggestedAction: 'Rotate it.', impactScore: 0.3, confidenceScore: 0.8, urgencyScore: 0.6,
    evidenceQuality: 'HIGH', attributionPrecision: 'META_PROVIDER', limitations: [], observationStart: new Date('2026-11-24T00:00:00Z'), observationEnd: new Date('2026-11-30T00:00:00Z'),
    comparisonStart: new Date('2026-11-17T00:00:00Z'), comparisonEnd: new Date('2026-11-23T00:00:00Z'), evidence: { source: 'META_PROVIDER_ATTRIBUTION', currency: 'EGP', current: { cpa: null, spend: 100 } },
    priority: 1, ...overrides,
  };
}

async function newStore(tz = 'Africa/Cairo') {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Findings', myshopifyDomain: `fnd-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: tz } });
  storeIds.push(store.id);
  return store.id;
}

function build(drafts: () => Array<RecommendationDraft & { priority: number }>, extra: { fail?: () => boolean } = {}) {
  const intelligence = {
    snapshot: async () => {
      if (extra.fail?.()) throw new Error('snapshot exploded');
      return { recommendations: drafts(), dataQuality: [] } as never;
    },
  };
  return new FindingsService(new FindingsRepository(), intelligence, buildDefaultFindingRegistry(), () => clock, async () => new Map([['CREATIVE:cr-1', 'UGC hero']]));
}

afterEach(async () => {
  await prisma.$executeRaw`DELETE FROM "WorkerSignal" WHERE name = 'findings'`;
  for (const storeId of storeIds.splice(0)) {
    await prisma.finding.deleteMany({ where: { storeId } });
    await prisma.findingGeneration.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.syncRun.deleteMany({ where: { shopifyConnection: { storeId } } });
    await prisma.shopifyConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Findings with a real database (AHM-175)', () => {
  it('updates the same Finding on the next day, and clears and reopens it', async () => {
    const storeId = await newStore();
    let current = [draft()];
    const service = build(() => current);

    clock = new Date('2026-12-01T10:00:00Z');
    expect(await service.generate(storeId, clock)).toMatchObject({ created: 1, updated: 0, cleared: 0, total: 1 });
    const [first] = await service.list(storeId);
    expect(first).toMatchObject({ area: 'ADS', status: 'ACTIVE', subject: { name: 'UGC hero' }, firstSeenAt: clock.toISOString() });
    expect(first!.evidence.find((e) => e.key === 'current.cpa')).toMatchObject({ value: null, state: 'UNKNOWN' });

    // The next day the window has moved but the condition is the same.
    clock = new Date('2026-12-02T10:00:00Z');
    current = [draft({ observationStart: new Date('2026-11-25T00:00:00Z'), observationEnd: new Date('2026-12-01T00:00:00Z'), severity: 'HIGH' })];
    expect(await service.generate(storeId, clock)).toMatchObject({ created: 0, updated: 1, cleared: 0 });
    const [second] = await service.list(storeId);
    expect(second!.id).toBe(first!.id);
    expect(second).toMatchObject({ severity: 'HIGH', firstSeenAt: '2026-12-01T10:00:00.000Z', lastSeenAt: '2026-12-02T10:00:00.000Z' });
    expect(await prisma.finding.count({ where: { storeId } })).toBe(1);

    // Gone: cleared, not deleted.
    clock = new Date('2026-12-03T10:00:00Z');
    current = [];
    expect(await service.generate(storeId, clock)).toMatchObject({ cleared: 1, total: 0 });
    expect(await service.list(storeId)).toEqual([]);
    expect(await service.list(storeId, { status: 'CLEARED' })).toMatchObject([{ id: first!.id, status: 'CLEARED', clearedAt: clock.toISOString() }]);

    // Back again: the same Finding reopens and keeps its first-seen time.
    clock = new Date('2026-12-04T10:00:00Z');
    current = [draft()];
    await service.generate(storeId, clock);
    expect(await service.list(storeId)).toMatchObject([{ id: first!.id, status: 'ACTIVE', clearedAt: null, firstSeenAt: '2026-12-01T10:00:00.000Z' }]);
  });

  it('reports a rule nobody registered and keeps the rest', async () => {
    const storeId = await newStore();
    const service = build(() => [draft(), draft({ ruleId: 'brand_new_rule', entityId: 'x' })]);
    const result = await service.generate(storeId, clock);
    expect(result).toMatchObject({ total: 1, unregisteredRules: ['brand_new_rule'] });
  });

  it('keeps the higher priority one when two results share an id', async () => {
    const storeId = await newStore();
    const service = build(() => [draft({ title: 'first' }), draft({ title: 'second' })]);
    await service.generate(storeId, clock);
    expect(await service.list(storeId)).toMatchObject([{ title: 'first' }]);
  });

  it('is scoped to the store and filters by area', async () => {
    const a = await newStore();
    const b = await newStore();
    const service = build(() => [draft(), draft({ ruleId: 'refund_rate_deterioration', category: 'COMMERCE_HEALTH', entityType: 'STORE', entityId: null, externalEntityId: null })]);
    await service.generate(a, clock);
    expect(await service.list(b)).toEqual([]);
    expect(await service.list(a, { area: 'MONEY' })).toMatchObject([{ ruleId: 'refund_rate_deterioration' }]);
    expect((await service.list(a)).length).toBe(2);
  });

  it('records bosta as the courier mode when a connection is active', async () => {
    const storeId = await newStore();
    const service = build(() => [draft()]);
    await service.generate(storeId, clock);
    expect((await service.list(storeId))[0]!.courierMode).toBe('none');
    await prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    await service.generate(storeId, clock);
    expect((await service.list(storeId))[0]!.courierMode).toBe('bosta');
  });

  it('schedules each store at its next 03:00 store-local and runs it when due', async () => {
    const storeId = await newStore('Africa/Cairo');
    clock = new Date('2026-12-01T10:00:00Z');
    const service = build(() => [draft()]);
    expect(await service.processDue(5)).toEqual({ claimed: 0 });
    const state = await prisma.findingGeneration.findUniqueOrThrow({ where: { storeId } });
    // Cairo is UTC+2 in December, so 03:00 local on the 2nd is 01:00 UTC.
    expect(state.nextDailyAt!.toISOString()).toBe('2026-12-02T01:00:00.000Z');

    clock = new Date('2026-12-02T01:00:01Z');
    expect((await service.processDue(5)).claimed).toBeGreaterThanOrEqual(1);
    const done = await prisma.findingGeneration.findUniqueOrThrow({ where: { storeId } });
    expect(done).toMatchObject({ status: 'IDLE', failureCount: 0, lastFindingCount: 1, claimToken: null });
    expect(done.nextDailyAt!.toISOString()).toBe('2026-12-03T01:00:00.000Z');
    expect(await service.list(storeId)).toHaveLength(1);
  });

  it('recomputes on request after a sync, debounced', async () => {
    const storeId = await newStore();
    clock = new Date('2026-12-01T10:00:00Z');
    const service = build(() => [draft()]);
    await service.processDue(5);
    await service.requestRecompute(storeId);
    await service.requestRecompute(storeId);
    clock = new Date('2026-12-01T10:01:00Z');
    expect((await service.processDue(5)).claimed).toBe(0);
    clock = new Date('2026-12-01T10:03:00Z');
    expect((await service.processDue(5)).claimed).toBeGreaterThanOrEqual(1);
    expect((await prisma.findingGeneration.findUniqueOrThrow({ where: { storeId } })).requestedAt).toBeNull();
    expect(await service.list(storeId)).toHaveLength(1);
  });

  it('backs off after a failure and keeps the earlier findings', async () => {
    const storeId = await newStore();
    clock = new Date('2026-12-01T10:00:00Z');
    let fail = false;
    const service = build(() => [draft()], { fail: () => fail });
    await service.generate(storeId, clock);
    await service.processDue(5);
    fail = true;
    await service.requestRecompute(storeId);
    clock = new Date('2026-12-01T10:05:00Z');
    await service.processDue(5);
    const failed = await prisma.findingGeneration.findUniqueOrThrow({ where: { storeId } });
    expect(failed).toMatchObject({ status: 'IDLE', failureCount: 1, lastError: 'snapshot exploded' });
    expect(failed.retryAt!.getTime()).toBeGreaterThan(clock.getTime());
    expect(await service.list(storeId)).toHaveLength(1);
    // Not retried before its time.
    expect((await service.processDue(5)).claimed).toBe(0);
  });

  it('asks for a recompute when a sync finishes, but not when it fails', async () => {
    const storeId = await newStore();
    const connection = await prisma.shopifyConnection.create({ data: { storeId, accessTokenCiphertext: 'x', apiVersion: '2026-07' } });
    const run = await prisma.syncRun.create({ data: { provider: 'SHOPIFY', shopifyConnectionId: connection.id, resourceType: 'Orders', apiVersion: '2026-07', status: 'RUNNING' } });
    await prisma.syncRun.update({ where: { id: run.id }, data: { status: 'FAILED' } });
    expect(await prisma.findingGeneration.findUnique({ where: { storeId } })).toBeNull();

    const run2 = await prisma.syncRun.create({ data: { provider: 'SHOPIFY', shopifyConnectionId: connection.id, resourceType: 'Products', apiVersion: '2026-07', status: 'RUNNING' } });
    await prisma.syncRun.update({ where: { id: run2.id }, data: { status: 'SUCCEEDED' } });
    const state = await prisma.findingGeneration.findUniqueOrThrow({ where: { storeId } });
    expect(state.requestedAt).not.toBeNull();
    expect(state.requestedAt!.getTime()).toBeGreaterThan(Date.now());
    // The trigger made the row without a daily time. The next worker pass gives it one.
    expect(state.nextDailyAt).toBeNull();
    await new FindingsRepository().ensureStates(new Date('2026-12-01T10:00:00Z'));
    expect((await prisma.findingGeneration.findUniqueOrThrow({ where: { storeId } })).nextDailyAt!.toISOString()).toBe('2026-12-02T01:00:00.000Z');
    const [signal] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT name FROM "WorkerSignal" WHERE name = 'findings'`;
    expect(signal?.name).toBe('findings');
  });
});
