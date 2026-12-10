import { describe, expect, it, vi } from 'vitest';

import type { FindingDecision } from '../../../../src/modules/intelligence/findings/decision.types.js';
import type { OutcomeSnapshot } from '../../../../src/modules/intelligence/findings/outcome.js';
import type { FindingOutcomeRepository, NewOutcome, OutcomeRecord } from '../../../../src/modules/intelligence/findings/outcome.repository.js';
import { FindingOutcomeService } from '../../../../src/modules/intelligence/findings/outcome.service.js';

const decision = (action: FindingDecision['action'], over: Partial<FindingDecision> = {}): FindingDecision => ({
  action, target: { type: 'CAMPAIGN', id: 'c1', name: 'Summer sale' }, change: null,
  moneyAtStake: { low: 100, expected: 100, high: 100, currency: 'EGP', state: 'KNOWN', horizonDays: 7, basis: 'b' },
  because: [], blockedBy: [], reviewAfterDays: 7, alsoConsidered: [], ...over,
});
const snap = (window: { from: string; to: string }, values: OutcomeSnapshot['values'], caveats: string[] = []): OutcomeSnapshot => ({ window, currency: 'EGP', values, caveats });

function fakeRepo(initial: OutcomeRecord[] = [], extra: { others?: number; timezone?: string } = {}) {
  const rows = [...initial];
  const repo = {
    storeTimezone: vi.fn(async () => extra.timezone ?? 'Africa/Cairo'),
    pendingFor: vi.fn(async (id: string) => rows.find((r) => r.findingRowId === id && r.verdict === 'PENDING') ?? null),
    createIfNonePending: vi.fn(async (input: NewOutcome) => {
      const existing = rows.find((r) => r.findingRowId === input.findingRowId && r.verdict === 'PENDING');
      if (existing) return { created: false, record: existing };
      const record: OutcomeRecord = { id: `o${rows.length + 1}`, findingKey: 'fnd_x', result: null, verdict: 'PENDING', summary: null, note: null, measuredAt: null, ...input };
      rows.push(record);
      return { created: true, record };
    }),
    due: vi.fn(async () => rows.filter((r) => r.verdict === 'PENDING')),
    otherDoneOnTarget: vi.fn(async () => extra.others ?? 0),
    complete: vi.fn(async (id: string, data: Partial<OutcomeRecord> & { result: OutcomeSnapshot | null }) => {
      const row = rows.find((r) => r.id === id)!;
      Object.assign(row, { verdict: data.verdict, summary: data.summary, note: data.note, result: data.result, measuredAt: data.measuredAt });
    }),
    latestByKeys: vi.fn(async () => new Map()),
  };
  return { repo: repo as unknown as FindingOutcomeRepository, rows, mocks: repo };
}

function measurer(actions: Array<'CUT' | 'SCALE' | 'RESTOCK'>, read: (window: { from: string; to: string }) => OutcomeSnapshot) {
  return { actions, snapshot: vi.fn(async ({ window }: { window: { from: string; to: string } }) => read(window)) };
}

describe('FindingOutcomeService.recordDone', () => {
  it('writes the numbers from the week before the day it was marked done', async () => {
    const { repo, rows } = fakeRepo();
    const m = measurer(['CUT'], (w) => snap(w, { spend: 1000 }));
    const service = new FindingOutcomeService(repo).registerMeasurer(m as never);
    await service.recordDone('s1', { findingRowId: 'f1', decision: decision('CUT') }, new Date('2026-12-10T10:00:00Z'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'CUT', doneOn: '2026-12-10', windowDays: 7, reviewOn: '2026-12-18', target: { type: 'CAMPAIGN', id: 'c1' } });
    expect(rows[0]!.baseline.window).toEqual({ from: '2026-12-03', to: '2026-12-09' });
    expect(rows[0]!.baseline.values.spend).toBe(1000);
  });

  it('does not duplicate when it is marked done again before the review', async () => {
    const { repo, rows } = fakeRepo();
    const m = measurer(['CUT'], (w) => snap(w, { spend: 1000 }));
    const service = new FindingOutcomeService(repo).registerMeasurer(m as never);
    await service.recordDone('s1', { findingRowId: 'f1', decision: decision('CUT') });
    await service.recordDone('s1', { findingRowId: 'f1', decision: decision('CUT') });
    expect(rows).toHaveLength(1);
    expect(m.snapshot).toHaveBeenCalledTimes(1);
  });

  it('ignores actions that are not measured, and findings with no decision', async () => {
    const { repo, rows } = fakeRepo();
    const m = measurer(['CUT', 'SCALE', 'RESTOCK'], (w) => snap(w, {}));
    const service = new FindingOutcomeService(repo).registerMeasurer(m as never);
    await service.recordDone('s1', { findingRowId: 'f1', decision: decision('FIX_CHECKOUT') });
    await service.recordDone('s1', { findingRowId: 'f2', decision: null });
    expect(rows).toHaveLength(0);
  });

  it('ignores an action nobody measures', async () => {
    const { repo, rows } = fakeRepo();
    await new FindingOutcomeService(repo).recordDone('s1', { findingRowId: 'f1', decision: decision('SCALE') });
    expect(rows).toHaveLength(0);
  });

  it('still records the decision when the numbers cannot be read, and the review will say it cannot judge', async () => {
    const { repo, rows } = fakeRepo();
    const m = { actions: ['CUT'], snapshot: vi.fn(async () => { throw new Error('provider down'); }) };
    const service = new FindingOutcomeService(repo).registerMeasurer(m as never);
    await service.recordDone('s1', { findingRowId: 'f1', decision: decision('CUT') });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.baseline.values).toEqual({});
    expect(rows[0]!.baseline.caveats[0]).toContain('could not be read');
  });
});

describe('FindingOutcomeService.processDue', () => {
  const pending = (over: Partial<OutcomeRecord> = {}): OutcomeRecord => ({
    id: 'o1', storeId: 's1', findingRowId: 'f1', findingKey: 'fnd_x', action: 'CUT', target: { type: 'CAMPAIGN', id: 'c1', name: 'Summer sale' },
    doneOn: '2026-12-10', windowDays: 7, reviewOn: '2026-12-18', doneAt: new Date('2026-12-10T10:00:00Z'),
    baseline: snap({ from: '2026-12-03', to: '2026-12-09' }, { spend: 1000, blendedSpend: 4000, blendedRoas: 2, blendedContribution: 300 }),
    result: null, verdict: 'PENDING', summary: null, note: null, measuredAt: null, ...over,
  });
  const after = (w: { from: string; to: string }, caveats: string[] = []) => snap(w, { spend: 500, blendedSpend: 3500, blendedRoas: 2.2, blendedContribution: 620 }, caveats);

  it('measures the week after and writes the verdict once the review day has come', async () => {
    const { repo, rows } = fakeRepo([pending()]);
    const m = measurer(['CUT'], (w) => after(w));
    const service = new FindingOutcomeService(repo, () => new Date('2026-12-18T04:00:00Z')).registerMeasurer(m as never);
    expect(await service.processDue()).toBe(1);
    expect(m.snapshot.mock.calls[0]![0].window).toEqual({ from: '2026-12-11', to: '2026-12-17' });
    expect(rows[0]).toMatchObject({ verdict: 'WORKED' });
    expect(rows[0]!.summary).toContain('Spend on Summer sale');
    expect(rows[0]!.measuredAt).toEqual(new Date('2026-12-18T04:00:00Z'));
  });

  it('waits when the last day of the window is not complete in the store timezone', async () => {
    const { repo, rows } = fakeRepo([pending()], { timezone: 'America/Los_Angeles' });
    const m = measurer(['CUT'], (w) => after(w));
    // 04:00 UTC on the 18th is still the evening of the 17th in Los Angeles.
    const service = new FindingOutcomeService(repo, () => new Date('2026-12-18T04:00:00Z')).registerMeasurer(m as never);
    expect(await service.processDue()).toBe(0);
    expect(rows[0]!.verdict).toBe('PENDING');
    expect(m.snapshot).not.toHaveBeenCalled();
  });

  it('is inconclusive when another decision on the same target was marked done in the period', async () => {
    const { repo, rows } = fakeRepo([pending()], { others: 1 });
    const service = new FindingOutcomeService(repo, () => new Date('2026-12-18T04:00:00Z')).registerMeasurer(measurer(['CUT'], (w) => after(w)) as never);
    await service.processDue();
    expect(rows[0]!.verdict).toBe('INCONCLUSIVE');
    expect(rows[0]!.summary).toContain('another decision on the same target');
  });

  it('keeps the outcome waiting when the numbers cannot be read yet, and gives up after two weeks', async () => {
    const failing = { actions: ['CUT'], snapshot: vi.fn(async () => { throw new Error('provider down'); }) };
    const waiting = fakeRepo([pending()]);
    await new FindingOutcomeService(waiting.repo, () => new Date('2026-12-19T04:00:00Z')).registerMeasurer(failing as never).processDue();
    expect(waiting.rows[0]!.verdict).toBe('PENDING');

    const stale = fakeRepo([pending()]);
    await new FindingOutcomeService(stale.repo, () => new Date('2027-01-05T04:00:00Z')).registerMeasurer(failing as never).processDue();
    expect(stale.rows[0]).toMatchObject({ verdict: 'INCONCLUSIVE' });
    expect(stale.rows[0]!.result).toBeNull();
  });
});
