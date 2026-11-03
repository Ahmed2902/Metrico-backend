import { beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ read: vi.fn(), gate: vi.fn() }));
vi.mock('../../../src/modules/conversion-delivery/recovery-reconciliation.repository.js', () => ({
  readRecoveryCohort: m.read,
  RECOVERY_COHORT_LIMIT: 500,
}));
vi.mock('../../../src/modules/conversion-delivery/recovery-preview.js', () => ({
  requireRecoveryPreview: m.gate,
}));
import { recoveryReconciliation } from '../../../src/modules/conversion-delivery/recovery-reconciliation.js';
const now = new Date('2026-11-03T12:00:00Z');
beforeEach(() => {
  vi.resetAllMocks();
  m.read.mockResolvedValue({
    connection: null,
    orders: [],
    truncated: false,
    deliveries: [],
    reasons: [],
  });
});
describe('recovery reconciliation boundaries', () => {
  it('checks the hidden preview gate before query parsing or database access', async () => {
    m.gate.mockImplementation(() => {
      throw new Error('disabled');
    });
    await expect(recoveryReconciliation('store', { secret: 'invalid' }, now)).rejects.toThrow(
      'disabled',
    );
    expect(m.read).not.toHaveBeenCalled();
  });
  it.each([
    { from: 'bad' },
    { from: ['2026-11-02T12:00:00Z'] },
    { unknown: 'value' },
    { from: '2026-11-03T12:00:00Z' },
    { to: '2026-11-04T12:00:00Z' },
    { from: '2026-10-25T00:00:00Z' },
    { from: '2026-10-01T00:00:00Z', to: '2026-10-02T00:00:00Z' },
  ])('rejects invalid or expensive query windows: %j', async (query) => {
    await expect(recoveryReconciliation('store', query, now)).rejects.toThrow();
    expect(m.read).not.toHaveBeenCalled();
  });
  it('defaults to one day and reports an empty disconnected store without fabricated rates', async () => {
    const result = await recoveryReconciliation('store', {}, now);
    expect(m.read).toHaveBeenCalledWith('store', new Date('2026-11-02T12:00:00Z'), now);
    expect(result).toMatchObject({
      connected: false,
      cohort: { importedOrders: 0, truncated: false },
    });
    expect(result.channels[0]).toMatchObject({
      ordersWithQueueRecord: 0,
      ordersWithoutQueueRecord: 0,
      matchingFieldCoverage: { denominatorPreparedRecords: 0 },
      acceptanceDelay: { averageSeconds: null },
      platformMatch: 'NOT_VERIFIED',
      attribution: 'NOT_VERIFIED',
    });
  });
  it('normalizes offsets and permits the exact seven-day boundary', async () => {
    await recoveryReconciliation(
      'store',
      { from: '2026-10-27T14:00:00+02:00', to: '2026-11-03T12:00:00Z' },
      now,
    );
    expect(m.read).toHaveBeenCalledWith('store', new Date('2026-10-27T12:00:00Z'), now);
  });
});
