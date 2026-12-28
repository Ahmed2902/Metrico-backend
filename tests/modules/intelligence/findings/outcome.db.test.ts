import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../../src/lib/prisma.js';
import type { FindingDecision } from '../../../../src/modules/intelligence/findings/decision.types.js';
import { FindingStatusService } from '../../../../src/modules/intelligence/findings/finding-status.service.js';
import { FindingsRepository } from '../../../../src/modules/intelligence/findings/findings.repository.js';
import type { OutcomeSnapshot } from '../../../../src/modules/intelligence/findings/outcome.js';
import { FindingOutcomeRepository } from '../../../../src/modules/intelligence/findings/outcome.repository.js';
import { FindingOutcomeService } from '../../../../src/modules/intelligence/findings/outcome.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const hex = () => randomUUID().replaceAll('-', '');

const decision: FindingDecision = {
  action: 'CUT', target: { type: 'CAMPAIGN', id: 'c1', name: 'Summer sale' }, change: null,
  moneyAtStake: { low: 100, expected: 100, high: 100, currency: 'EGP', state: 'KNOWN', horizonDays: 7, basis: 'b' },
  because: [], blockedBy: [], reviewAfterDays: 7, alsoConsidered: [],
};

async function seed(dec: FindingDecision | null = decision) {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Outcome', myshopifyDomain: `out-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const key = `fnd_${hex()}`;
  const now = new Date('2026-12-10T08:00:00Z');
  const row = await prisma.finding.create({ data: { storeId: store.id, key, ruleId: 'ads_below_break_even', area: 'ADS', subjectType: 'CAMPAIGN', subjectId: 'c1', payload: { id: key, decision: dec }, firstSeenAt: now, lastSeenAt: now } });
  return { storeId: store.id, key, rowId: row.id };
}

const snapshot = (window: { from: string; to: string }, values: OutcomeSnapshot['values']): OutcomeSnapshot => ({ window, currency: 'EGP', values, caveats: [] });
function services(clock: () => Date) {
  const outcomes = new FindingOutcomeService(new FindingOutcomeRepository(), clock);
  const measurer = {
    actions: ['CUT'] as const,
    snapshot: vi.fn(async ({ window }: { window: { from: string; to: string } }) => snapshot(window, window.from < '2026-12-10' ? { spend: 1000, blendedSpend: 4000, blendedRoas: 2, blendedContribution: 300 } : { spend: 500, blendedSpend: 3500, blendedRoas: 2.2, blendedContribution: 620 })),
  };
  outcomes.registerMeasurer(measurer as never);
  const status = new FindingStatusService(new FindingsRepository(), clock, outcomes);
  return { outcomes, status, measurer };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) await prisma.store.delete({ where: { id: storeId } });
});

describeDatabase('Did the advice work, with a real database (AHM-254)', () => {
  it('marking Done writes a baseline once, however many times it is marked', async () => {
    const { storeId, key, rowId } = await seed();
    const { status, measurer } = services(() => new Date('2026-12-10T10:00:00Z'));
    await status.change(storeId, key, { status: 'DONE' }, null);
    await status.change(storeId, key, { status: 'NEW' }, null);
    await status.change(storeId, key, { status: 'DONE' }, null);
    const rows = await prisma.findingOutcome.findMany({ where: { findingId: rowId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'CUT', targetId: 'c1', verdict: 'PENDING', windowDays: 7 });
    expect(rows[0]!.doneOn.toISOString().slice(0, 10)).toBe('2026-12-10');
    expect(rows[0]!.reviewOn.toISOString().slice(0, 10)).toBe('2026-12-18');
    expect(rows[0]!.baseline).toMatchObject({ values: { spend: 1000 } });
    expect(measurer.snapshot).toHaveBeenCalledTimes(1);
  });

  it('makes one row when two requests mark it Done at the same moment', async () => {
    const { storeId, rowId } = await seed();
    const { outcomes } = services(() => new Date('2026-12-10T10:00:00Z'));
    await Promise.all([outcomes.recordDone(storeId, { findingRowId: rowId, decision }), outcomes.recordDone(storeId, { findingRowId: rowId, decision })]);
    expect(await prisma.findingOutcome.count({ where: { findingId: rowId } })).toBe(1);
  });

  it('does not record anything for a decision that is not a cut, raise or restock', async () => {
    const { storeId, key, rowId } = await seed({ ...decision, action: 'FIX_CHECKOUT' });
    await services(() => new Date('2026-12-10T10:00:00Z')).status.change(storeId, key, { status: 'DONE' }, null);
    expect(await prisma.findingOutcome.count({ where: { findingId: rowId } })).toBe(0);
  });

  it('the daily job writes the verdict after the review day, and the finding can read it', async () => {
    const { storeId, key, rowId } = await seed();
    let now = new Date('2026-12-10T10:00:00Z');
    const { status, outcomes } = services(() => now);
    await status.change(storeId, key, { status: 'DONE' }, null);

    now = new Date('2026-12-17T10:00:00Z');
    expect(await outcomes.processDue()).toBe(0);
    expect((await prisma.findingOutcome.findFirst({ where: { findingId: rowId } }))!.verdict).toBe('PENDING');

    now = new Date('2026-12-18T10:00:00Z');
    expect(await outcomes.processDue()).toBeGreaterThanOrEqual(1);
    const row = (await prisma.findingOutcome.findFirst({ where: { findingId: rowId } }))!;
    expect(row).toMatchObject({ verdict: 'WORKED' });
    expect(row.measuredAt).toEqual(now);
    expect(row.result).toMatchObject({ window: { from: '2026-12-11', to: '2026-12-17' } });

    const view = (await outcomes.forKeys(storeId, [key])).get(key)!;
    expect(view).toMatchObject({ verdict: 'WORKED', action: 'CUT', doneOn: '2026-12-10', reviewOn: '2026-12-18' });
    expect(view.before.values.spend).toBe(1000);
    expect(view.after!.values.spend).toBe(500);

    expect(await outcomes.trackRecord(storeId)).toEqual({ done: 1, waiting: 0, worked: 1, didNotWork: 0, unclear: 0 });

    // A reviewed outcome is not measured again, and marking Done again starts a new one.
    expect(await outcomes.processDue()).toBe(0);
    await status.change(storeId, key, { status: 'NEW' }, null);
    await status.change(storeId, key, { status: 'DONE' }, null);
    expect(await prisma.findingOutcome.count({ where: { findingId: rowId } })).toBe(2);
  });

  it('is removed with the finding and with the store', async () => {
    const { storeId, key, rowId } = await seed();
    await services(() => new Date('2026-12-10T10:00:00Z')).status.change(storeId, key, { status: 'DONE' }, null);
    expect(await prisma.findingOutcome.count({ where: { storeId } })).toBe(1);
    await prisma.finding.delete({ where: { id: rowId } });
    expect(await prisma.findingOutcome.count({ where: { storeId } })).toBe(0);

    const second = await seed();
    await services(() => new Date('2026-12-10T10:00:00Z')).status.change(second.storeId, second.key, { status: 'DONE' }, null);
    await prisma.store.delete({ where: { id: second.storeId } });
    storeIds.splice(storeIds.indexOf(second.storeId), 1);
    expect(await prisma.findingOutcome.count({ where: { storeId: second.storeId } })).toBe(0);
  });
});
