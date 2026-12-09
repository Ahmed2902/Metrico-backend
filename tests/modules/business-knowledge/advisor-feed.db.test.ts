import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { AdvisorFeedService } from '../../../src/modules/business-knowledge/advisor-feed.service.js';
import { BrainService } from '../../../src/modules/business-knowledge/brain.service.js';
import { buildDefaultFindingRegistry } from '../../../src/modules/intelligence/findings/default-registry.js';
import { FindingStatusService } from '../../../src/modules/intelligence/findings/finding-status.service.js';
import { FindingsRepository } from '../../../src/modules/intelligence/findings/findings.repository.js';
import { FindingsService } from '../../../src/modules/intelligence/findings/findings.service.js';
import type { RecommendationDraft } from '../../../src/modules/intelligence/intelligence.types.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];
let clock = new Date('2026-12-10T10:00:00.000Z');

const registry = buildDefaultFindingRegistry().register([{ ruleId: 'courier_test_rule', area: 'DELIVERY', domain: 'delivery', description: 'test', nextCheck: 'later', requiresCourier: true }]);

function draft(overrides: Partial<RecommendationDraft> = {}): RecommendationDraft & { priority: number } {
  return {
    ruleId: 'campaign_efficiency_deterioration', ruleVersion: '2', category: 'CAMPAIGN_EFFICIENCY', severity: 'MEDIUM', entityType: 'CAMPAIGN', entityId: 'c1', externalEntityId: 'm1',
    title: 'Campaign efficiency weakened', summary: 'Spend rose, efficiency fell.', suggestedAction: 'Review.', impactScore: 0.4, confidenceScore: 0.8, urgencyScore: 0.5,
    evidenceQuality: 'HIGH', attributionPrecision: 'META_PROVIDER', limitations: [], observationStart: new Date('2026-12-01T00:00:00Z'), observationEnd: new Date('2026-12-07T00:00:00Z'),
    comparisonStart: new Date('2026-11-24T00:00:00Z'), comparisonEnd: new Date('2026-11-30T00:00:00Z'), evidence: { source: 'META_PROVIDER_ATTRIBUTION', currency: 'EGP', current: { roas: 2.4, cpa: 80 } }, priority: 1, ...overrides,
  };
}

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Feed', myshopifyDomain: `feed-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const user = await prisma.user.create({ data: { email: `feed-${unique}@example.test`, name: 'Mona' } });
  userIds.push(user.id);
  return { storeId: store.id, userId: user.id };
}
const generator = (drafts: () => Array<RecommendationDraft & { priority: number }>) =>
  new FindingsService(new FindingsRepository(), { snapshot: async () => ({ recommendations: drafts(), dataQuality: [] }) as never }, registry, () => clock, async () => new Map());
const statuses = (at = clock) => new FindingStatusService(new FindingsRepository(), () => at);
const feed = (at = clock) => new AdvisorFeedService(new BrainService(undefined, () => at), () => at, statuses(at), registry);

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.businessBrainHistory.deleteMany({ where: { storeId } });
    await prisma.businessBrainSection.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } });
});

describeDatabase('Advisor feed with a real database (AHM-176)', () => {
  it('lists open findings ranked by impact, and shows the courier prompt when there is no courier', async () => {
    const { storeId } = await setup();
    await generator(() => [draft({ entityId: 'c1', impactScore: 0.3 }), draft({ entityId: 'c2', impactScore: 0.6 }), draft({ ruleId: 'refund_rate_deterioration', category: 'COMMERCE_HEALTH', entityType: 'STORE', entityId: null, externalEntityId: null, impactScore: 0.2 })]).generate(storeId, clock);
    const result = await feed().feed(storeId, { status: 'OPEN', page: 1, pageSize: 20 });
    expect(result.items.map((i: any) => i.kind === 'FINDING' ? i.subject.id ?? i.area : i.kind)).toEqual(['c2', 'c1', 'MONEY', 'COURIER_PROMPT']);
    // The courier prompt is a note, not a finding: it is in the items but not in the total.
    expect(result.total).toBe(3);
    expect(result.generation).toMatchObject({ lastSucceededAt: null });
    expect(result.counts).toMatchObject({ NEW: 3, SEEN: 0, RESOLVED: 0 });
    expect(result.courierMode).toBe('none');
    expect((result.items[0] as any)).toMatchObject({ status: 'NEW', area: 'ADS', evidenceCount: 2, rank: { boost: 0, reasons: [] } });
    expect((result.items[0] as any).evidence).toBeUndefined();
  });

  it('leaves findings about money out of the feed and the detail for someone who may not see money, with the total to match', async () => {
    const { storeId } = await setup();
    await generator(() => [draft({ entityId: 'c1' }), draft({ ruleId: 'refund_rate_deterioration', category: 'COMMERCE_HEALTH', entityType: 'STORE', entityId: null, externalEntityId: null }), draft({ ruleId: 'customers_repeat_rate_dropping', category: 'CUSTOMER_HEALTH', entityType: 'STORE', entityId: null, externalEntityId: null, title: 'Repeat rate is dropping' })]).generate(storeId, clock);
    const all = await feed().feed(storeId, { status: 'OPEN', page: 1, pageSize: 20 }, true);
    const limited = await feed().feed(storeId, { status: 'OPEN', page: 1, pageSize: 20 }, false);
    const findings = (r: typeof all) => r.items.filter((i: any) => i.kind === 'FINDING').map((i: any) => i.ruleId);
    expect(findings(all).sort()).toEqual(['campaign_efficiency_deterioration', 'customers_repeat_rate_dropping', 'refund_rate_deterioration']);
    expect(findings(limited)).toEqual(['customers_repeat_rate_dropping']);
    expect(limited.total).toBe(1); // the courier prompt is a note and never counts
    const moneyId = (all.items.find((i: any) => i.ruleId === 'refund_rate_deterioration') as { id: string }).id;
    await expect(feed().detail(storeId, moneyId, true)).resolves.toMatchObject({ id: moneyId });
    await expect(feed().detail(storeId, moneyId, false)).rejects.toMatchObject({ code: 'FINDING_NOT_FOUND' });
  });

  it('hides the money in a decision on the feed and the detail for someone who may not see money, as the top list does', async () => {
    const { storeId } = await setup();
    const decision = { action: 'RESTOCK' as const, change: { metric: 'Units on hand', from: 4, to: 40, percent: 9, unit: 'UNITS' as const, currency: null }, moneyAtStake: { low: 100, expected: 200, high: 300, currency: 'EGP', basis: 'Lost sales while out of stock.' }, reviewAfterDays: 7 };
    await generator(() => [draft({ ruleId: 'customers_repeat_rate_dropping', category: 'CUSTOMER_HEALTH', entityType: 'STORE', entityId: null, externalEntityId: null, decision })]).generate(storeId, clock);
    const open = { status: 'OPEN' as const, page: 1, pageSize: 20 };
    const item = (await feed().feed(storeId, open, false)).items.find((i: any) => i.kind === 'FINDING') as any;
    expect(item.decision.moneyAtStake).toMatchObject({ low: null, expected: null, high: null, state: 'UNKNOWN', basis: '' });
    expect(item.decision.change).toMatchObject({ from: null, to: null, currency: null, percent: 9 });
    const detail = (await feed().detail(storeId, item.id, false)) as any;
    expect(detail.decision.moneyAtStake.expected).toBeNull();
    const full = (await feed().detail(storeId, item.id, true)) as any;
    expect(full.decision.moneyAtStake.expected).toBe(200);
  });

  it('filters by area and leaves the prompt out of other areas', async () => {
    const { storeId } = await setup();
    await generator(() => [draft(), draft({ ruleId: 'refund_rate_deterioration', category: 'COMMERCE_HEALTH', entityType: 'STORE', entityId: null, externalEntityId: null })]).generate(storeId, clock);
    const money = await feed().feed(storeId, { area: 'MONEY', status: 'OPEN', page: 1, pageSize: 20 });
    expect(money.items.map((i: any) => i.kind)).toEqual(['FINDING']);
    const delivery = await feed().feed(storeId, { area: 'DELIVERY', status: 'OPEN', page: 1, pageSize: 20 });
    expect(delivery.items.map((i: any) => i.kind)).toEqual(['COURIER_PROMPT']);
  });

  it('closes the courier prompt for good, only for an owner call, and omits it with a courier', async () => {
    const { storeId, userId } = await setup();
    await generator(() => [draft()]).generate(storeId, clock);
    expect((await feed().feed(storeId, { status: 'OPEN', page: 1, pageSize: 20 })).items.some((i: any) => i.kind === 'COURIER_PROMPT')).toBe(true);
    await feed().dismissCourierPrompt(storeId, userId);
    expect((await feed().feed(storeId, { status: 'OPEN', page: 1, pageSize: 20 })).items.map((i: any) => i.kind)).toEqual(['FINDING']);
    // Dismissed for good: it stays closed on the next generation.
    await generator(() => [draft()]).generate(storeId, clock);
    expect((await feed().feed(storeId, { status: 'OPEN', page: 1, pageSize: 20 })).total).toBe(1);

    const { storeId: other } = await setup();
    await prisma.courierConnection.create({ data: { storeId: other, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    await generator(() => [draft()]).generate(other, clock);
    const withCourier = await feed().feed(other, { status: 'OPEN', page: 1, pageSize: 20 });
    expect(withCourier.courierMode).toBe('bosta');
    expect(withCourier.items.map((i: any) => i.kind)).toEqual(['FINDING']);
    expect((withCourier.items[0] as any).courierMode).toBe('bosta');
  });

  it('never runs a courier-only rule without a courier, and hides its findings after a disconnect', async () => {
    const { storeId } = await setup();
    const courierDraft = () => draft({ ruleId: 'courier_test_rule', category: 'DATA_QUALITY', entityType: 'STORE', entityId: null, externalEntityId: null, title: 'Late deliveries' });
    expect((await generator(() => [draft(), courierDraft()]).generate(storeId, clock)).total).toBe(1);

    const connection = await prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    expect((await generator(() => [draft(), courierDraft()]).generate(storeId, clock)).total).toBe(2);
    expect((await feed().feed(storeId, { area: 'DELIVERY', status: 'OPEN', page: 1, pageSize: 20 })).items).toHaveLength(1);

    // Disconnected: the stored finding is hidden at once, before the next generation clears it.
    await prisma.courierConnection.update({ where: { id: connection.id }, data: { status: 'DISCONNECTED' } });
    const after = await feed().feed(storeId, { area: 'DELIVERY', status: 'ALL', page: 1, pageSize: 20 });
    expect(after.items.map((i: any) => i.kind)).toEqual(['COURIER_PROMPT']);
  });

  it('changes status with an audit trail, scoped to the store', async () => {
    const { storeId, userId } = await setup();
    const { storeId: otherStore } = await setup();
    await generator(() => [draft()]).generate(storeId, clock);
    const [{ id }] = await new FindingsRepository().list(storeId);

    await expect(statuses().change(otherStore, id!, { status: 'SEEN' }, userId)).rejects.toMatchObject({ code: 'FINDING_NOT_FOUND', statusCode: 404 });
    await expect(feed().detail(otherStore, id!)).rejects.toMatchObject({ code: 'FINDING_NOT_FOUND' });

    await feed().changeStatus(storeId, id!, { status: 'SEEN' }, userId);
    const dismissed = await feed(new Date(clock.getTime() + 60_000)).changeStatus(storeId, id!, { status: 'DISMISSED', reason: 'NOT_RELEVANT', note: 'Seasonal' }, userId);
    expect(dismissed).toMatchObject({ status: 'DISMISSED', dismissReason: 'NOT_RELEVANT', statusNote: 'Seasonal', statusChangedByUserId: userId });
    expect(dismissed.history.map((h) => [h.fromStatus, h.toStatus, h.actorUserId])).toEqual([['SEEN', 'DISMISSED', userId], ['NEW', 'SEEN', userId]]);
    expect((await feed().feed(storeId, { status: 'OPEN', page: 1, pageSize: 20 })).items.some((i: any) => i.kind === 'FINDING')).toBe(false);
    expect((await feed().feed(storeId, { status: 'DISMISSED', page: 1, pageSize: 20 })).items).toHaveLength(1);
    expect((await feed().feed(otherStore, { status: 'ALL', page: 1, pageSize: 20 })).items.filter((i: any) => i.kind === 'FINDING')).toEqual([]);
  });

  it('snoozes until a date, then brings the finding back as new', async () => {
    const { storeId, userId } = await setup();
    await generator(() => [draft()]).generate(storeId, clock);
    const [{ id }] = await new FindingsRepository().list(storeId);
    await expect(feed().changeStatus(storeId, id!, { status: 'SNOOZED', snoozedUntil: '2026-12-09T00:00:00Z' }, userId)).rejects.toMatchObject({ code: 'FINDING_SNOOZE_INVALID' });
    await feed().changeStatus(storeId, id!, { status: 'SNOOZED', snoozedUntil: '2026-12-15T00:00:00Z' }, userId);
    expect((await feed().feed(storeId, { status: 'SNOOZED', page: 1, pageSize: 20 })).counts.SNOOZED).toBe(1);
    expect((await feed(new Date('2026-12-16T00:00:00Z')).feed(storeId, { status: 'OPEN', page: 1, pageSize: 20 })).items.some((i: any) => i.kind === 'FINDING' && i.status === 'NEW')).toBe(true);
  });

  it('turns a finding that clears by itself into resolved, read only, and reopens a done one that comes back', async () => {
    const { storeId, userId } = await setup();
    let current = [draft()];
    await generator(() => current).generate(storeId, clock);
    const [{ id }] = await new FindingsRepository().list(storeId);
    await feed().changeStatus(storeId, id!, { status: 'DONE' }, userId);

    current = [];
    clock = new Date('2026-12-11T10:00:00Z');
    await generator(() => current).generate(storeId, clock);
    const resolved = await feed().feed(storeId, { status: 'RESOLVED', page: 1, pageSize: 20 });
    expect(resolved.items).toMatchObject([{ status: 'RESOLVED', resolvedAt: clock.toISOString() }]);
    await expect(feed().changeStatus(storeId, id!, { status: 'SEEN' }, userId)).rejects.toMatchObject({ code: 'FINDING_RESOLVED', statusCode: 409 });

    // The same condition returns: a done finding is a new problem again, and the history says the system did it.
    current = [draft()];
    clock = new Date('2026-12-12T10:00:00Z');
    await generator(() => current).generate(storeId, clock);
    const back = await feed().detail(storeId, id!);
    expect(back.status).toBe('NEW');
    expect(back.history[0]).toMatchObject({ fromStatus: 'DONE', toStatus: 'NEW', actorUserId: null });
    clock = new Date('2026-12-10T10:00:00Z');
  });

  it('keeps a dismissed finding dismissed when it comes back', async () => {
    const { storeId, userId } = await setup();
    let current = [draft()];
    await generator(() => current).generate(storeId, clock);
    const [{ id }] = await new FindingsRepository().list(storeId);
    await feed().changeStatus(storeId, id!, { status: 'DISMISSED', reason: 'DISAGREE' }, userId);
    current = [];
    await generator(() => current).generate(storeId, clock);
    current = [draft()];
    await generator(() => current).generate(storeId, clock);
    expect((await feed().detail(storeId, id!)).status).toBe('DISMISSED');
  });

  it('ranks with Brain goals when set, falls back to impact when not, and attaches rules and seasons', async () => {
    const { storeId, userId } = await setup();
    await generator(() => [
      draft({ entityId: 'high-roas', impactScore: 0.5, evidence: { currency: 'EGP', current: { roas: 5, cpa: 10 } } }),
      draft({ entityId: 'low-roas', impactScore: 0.3, evidence: { currency: 'EGP', current: { roas: 1.5, cpa: 10 } } }),
    ]).generate(storeId, clock);
    const order = async () => (await feed().feed(storeId, { status: 'OPEN', area: 'ADS', page: 1, pageSize: 20 }));

    const before = await order();
    expect(before.items.map((i: any) => i.subject.id)).toEqual(['high-roas', 'low-roas']);
    expect(before.context).toMatchObject({ goals: null, rules: [], seasons: [] });

    const brain = new BrainService(undefined, () => clock);
    await brain.update(storeId, userId, 'GOALS', { targetRoas: 3 });
    await brain.update(storeId, userId, 'RULES', { items: [{ text: 'Never discount the hero product' }] });
    await brain.update(storeId, userId, 'SEASONALITY', { items: [{ name: 'White Friday', startDate: '2026-12-01', endDate: '2026-12-12', expectedEffect: 'Spend and orders up' }, { name: 'Far off', startDate: '2027-06-01', endDate: '2027-06-10' }] });
    const after = await order();
    expect(after.items.map((i: any) => i.subject.id)).toEqual(['low-roas', 'high-roas']);
    expect((after.items[0] as any).rank).toMatchObject({ boost: 0.25, reasons: [{ code: 'ROAS_BELOW_TARGET' }] });
    expect(after.context.goals).toMatchObject({ targetRoas: 3 });
    expect(after.context.rules).toMatchObject([{ text: 'Never discount the hero product' }]);
    expect(after.context.seasons.map((s) => s.name)).toEqual(['White Friday']);
    // The finding's window (1st to 7th) overlaps White Friday.
    expect((after.items[0] as any).seasonIds).toHaveLength(1);

    const [{ id }] = (await new FindingsRepository().list(storeId)).filter((f) => f.subject.id === 'low-roas');
    const detail = await feed().detail(storeId, id!);
    expect(detail.evidence.length).toBeGreaterThan(0);
    expect(detail.rank.reasons[0]?.code).toBe('ROAS_BELOW_TARGET');
  });

  it('pages the ranked list', async () => {
    const { storeId } = await setup();
    await generator(() => [1, 2, 3, 4, 5].map((n) => draft({ entityId: `c${n}`, impactScore: n / 10 }))).generate(storeId, clock);
    await prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    const first = await feed().feed(storeId, { status: 'OPEN', page: 1, pageSize: 2 });
    const second = await feed().feed(storeId, { status: 'OPEN', page: 2, pageSize: 2 });
    const third = await feed().feed(storeId, { status: 'OPEN', page: 3, pageSize: 2 });
    expect(first.total).toBe(5);
    expect([...first.items, ...second.items, ...third.items].map((i: any) => i.subject.id)).toEqual(['c5', 'c4', 'c3', 'c2', 'c1']);
  });
});
