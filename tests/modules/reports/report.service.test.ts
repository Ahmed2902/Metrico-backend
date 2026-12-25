import { afterEach, describe, expect, it, vi } from 'vitest';

import { courierModeService } from '../../../src/modules/delivery/index.js';
import { ReportService } from '../../../src/modules/reports/report.service.js';
import { syncHealthService } from '../../../src/modules/sync-health/index.js';

const NOW = new Date('2026-03-10T10:00:00Z');
const store = { id: 's', ianaTimezone: 'Africa/Cairo', currencyCode: 'EGP' };
const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));

function setup(opts: { shopify?: string; courier?: string | null; profitAndLoss?: boolean } = {}) {
  const created: Array<Record<string, unknown>> = [];
  const repository = {
    storeInfo: vi.fn().mockResolvedValue(store),
    courierConnection: vi.fn().mockResolvedValue(opts.courier === null ? null : { status: opts.courier ?? 'ACTIVE', lastSyncedAt: null }),
    versionsOf: vi.fn().mockResolvedValue([]),
    versionMarkers: vi.fn().mockResolvedValue({ costs: {}, fx: {} }),
    find: vi.fn(),
    list: vi.fn(),
    create: vi.fn(async (data: Record<string, unknown>) => { created.push(data); return { ...data, id: 'new', periodFrom: data.periodFrom, periodTo: data.periodTo, createdAt: NOW }; }),
  };
  spies.push(
    vi.spyOn(syncHealthService, 'read').mockResolvedValue({
      integrations: [{ provider: 'SHOPIFY', connectionStatus: 'ACTIVE', freshness: opts.shopify ?? 'FRESH', lastSuccessAt: NOW }],
    } as never),
    vi.spyOn(courierModeService, 'get').mockResolvedValue(opts.courier === null ? 'none' : 'bosta'),
  );
  const producers = {
    commerce: vi.fn(async () => ({ revenue: { state: 'KNOWN', amount: 1000 } })),
    fulfilment: vi.fn(async () => ({ orders: 10 })),
    courierOutcomes: vi.fn(async () => ({ deliveryRate: { state: 'AVAILABLE', value: 0.8 } })),
    dataQuality: vi.fn(async () => ({ overallScore: 90 })),
    profitAndLoss: vi.fn(async () => ({ month: '2026-02', lines: [] })),
  };
  return { service: new ReportService(repository as never, () => NOW, producers as never, { isEnabledOrThrow: async () => opts.profitAndLoss ?? true }), repository, producers, created };
}
const week = { type: 'WEEKLY_BUSINESS_REVIEW', from: '2026-03-02', to: '2026-03-08' };

describe('ReportService (AHM-215)', () => {
  it('makes a COMPLETE report with the numbers and the source readiness at that time', async () => {
    const { service, created } = setup();
    await service.create('s', 'u1', week);
    expect(created[0]).toMatchObject({ storeId: 's', type: 'WEEKLY_BUSINESS_REVIEW', version: 1, supersedesId: null, completeness: 'COMPLETE', courierMode: 'bosta', createdByUserId: 'u1', timezone: 'Africa/Cairo' });
    expect(created[0]!.content).toEqual({ commerce: { revenue: { state: 'KNOWN', amount: 1000 } }, fulfilment: { orders: 10 }, courierOutcomes: { deliveryRate: { state: 'AVAILABLE', value: 0.8 } }, dataQuality: { overallScore: 90 } });
    expect(created[0]!.missing).toEqual([]);
    expect(created[0]!.versions).toEqual({ costs: {}, fx: {} });
  });

  it('a partial report lists exactly what is missing and has no entry for the withheld section', async () => {
    const { service, created, producers } = setup({ courier: null });
    await service.create('s', null, week);
    expect(created[0]).toMatchObject({ completeness: 'PARTIAL', courierMode: 'none' });
    expect(created[0]!.missing).toEqual([{ section: 'courierOutcomes', source: 'COURIER', state: 'NOT_CONNECTED', severity: 'WITHHELD', reason: 'The courier (Bosta) is not connected' }]);
    expect(Object.keys(created[0]!.content as object)).toEqual(['commerce', 'fulfilment', 'dataQuality']);
    expect(producers.courierOutcomes).not.toHaveBeenCalled();
  });

  it('a section that fails to read is withheld with the reason, not saved empty', async () => {
    const { service, created, producers } = setup();
    producers.fulfilment.mockRejectedValue(new Error('db down'));
    await service.create('s', null, week);
    expect(created[0]).toMatchObject({ completeness: 'PARTIAL' });
    expect(created[0]!.content).not.toHaveProperty('fulfilment');
    expect(JSON.stringify(created[0]!.missing)).toContain('db down');
  });

  it('is BLOCKED when no section can be produced and saves nothing', async () => {
    const { service, repository } = setup({ shopify: 'FRESH' });
    spies.push(vi.spyOn(syncHealthService, 'read').mockResolvedValue({ integrations: [] } as never));
    await expect(service.create('s', null, { type: 'MONEY_SUMMARY', from: '2026-03-02', to: '2026-03-08' })).rejects.toMatchObject({ statusCode: 409, code: 'REPORT_BLOCKED' });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('a second report for the same period is refused and points at the first', async () => {
    const { service, repository } = setup();
    repository.versionsOf.mockResolvedValue([{ id: 'r1', version: 1 }]);
    await expect(service.create('s', null, week)).rejects.toMatchObject({ statusCode: 409, code: 'REPORT_ALREADY_EXISTS' });
  });

  it('only completed days, in order, within a year, of a known type', async () => {
    const { service } = setup();
    await expect(service.create('s', null, { ...week, type: 'NOPE' })).rejects.toMatchObject({ code: 'REPORT_TYPE_UNKNOWN' });
    await expect(service.create('s', null, { ...week, from: '2026-03-09', to: '2026-03-02' })).rejects.toMatchObject({ code: 'REPORT_PERIOD_INVALID' });
    await expect(service.create('s', null, { ...week, to: '2026-03-10' })).rejects.toMatchObject({ code: 'REPORT_PERIOD_NOT_COMPLETE' });
    await expect(service.create('s', null, { ...week, from: '2024-01-01' })).rejects.toMatchObject({ code: 'REPORT_PERIOD_TOO_LONG' });
  });

  it('a profit and loss covers one whole calendar month, and only where it is switched on', async () => {
    const february = { type: 'PROFIT_AND_LOSS', from: '2026-02-01', to: '2026-02-28' };
    const { service, created } = setup();
    for (const bad of [{ to: '2026-02-27' }, { from: '2026-02-02' }, { from: '2026-01-01' }, { from: '2026-03-01', to: '2026-03-09' }])
      await expect(service.create('s', null, { ...february, ...bad })).rejects.toMatchObject({ code: 'REPORT_PERIOD_INVALID' });
    await service.create('s', null, february);
    expect(created[0]!.content).toEqual({ profitAndLoss: { month: '2026-02', lines: [] } });
    const off = setup({ profitAndLoss: false });
    await expect(off.service.create('s', null, february)).rejects.toMatchObject({ code: 'REPORT_BLOCKED', details: { missing: [{ reason: 'The profit and loss is not switched on for this store' }] } });
    expect(off.repository.create).not.toHaveBeenCalled();
  });

  it('a correction is the next version, names what it replaces and keeps the reason', async () => {
    const { service, repository, created } = setup();
    const original = { id: 'r1', storeId: 's', type: 'MONEY_SUMMARY', periodFrom: new Date('2026-03-02'), periodTo: new Date('2026-03-08'), version: 1 };
    repository.find.mockResolvedValue(original);
    repository.versionsOf.mockResolvedValue([original]);
    await service.correct('s', 'u1', 'r1', 'COGS were wrong');
    expect(created[0]).toMatchObject({ version: 2, supersedesId: 'r1', correctionReason: 'COGS were wrong', type: 'MONEY_SUMMARY' });
  });

  it('an old version cannot be corrected; the latest is named', async () => {
    const { service, repository } = setup();
    const v1 = { id: 'r1', type: 'MONEY_SUMMARY', periodFrom: new Date('2026-03-02'), periodTo: new Date('2026-03-08'), version: 1 };
    repository.find.mockResolvedValue(v1);
    repository.versionsOf.mockResolvedValue([v1, { ...v1, id: 'r2', version: 2 }]);
    await expect(service.correct('s', null, 'r1', 'again')).rejects.toMatchObject({ code: 'REPORT_NOT_LATEST', statusCode: 409 });
  });

  it('readiness previews what a report could show without making one', async () => {
    const { service, repository } = setup({ courier: null });
    const out = await service.readiness('s', week);
    expect(out).toMatchObject({ completeness: 'PARTIAL', withheld: ['courierOutcomes'] });
    expect(repository.create).not.toHaveBeenCalled();
  });
});
