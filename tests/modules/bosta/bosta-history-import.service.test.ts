import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { BostaApiError } from '../../../src/modules/bosta/bosta.client.js';
import { BostaHistoryImportService } from '../../../src/modules/bosta/history/bosta-history-import.service.js';
import type { HistoryImportState } from '../../../src/modules/bosta/history/bosta-history.state.js';
import { encryptSecret } from '../../../src/modules/integrations/index.js';

const NOW = new Date('2026-12-08T12:00:00Z');
const DAY = 86_400_000;

type Fake = { id: string; storeId: string; status: string; credentialCiphertext: string; lastSyncedAt: Date | null; historyImport: HistoryImportState | null };

function running(extra: Partial<HistoryImportState> = {}): HistoryImportState {
  return {
    kind: 'HISTORY', status: 'RUNNING', from: '2025-12-08T12:00:00.000Z', to: NOW.toISOString(), nextPage: 0, imported: 0, skipped: 0, pages: 0,
    startedAt: NOW.toISOString(), updatedAt: NOW.toISOString(), failures: 0, ...extra,
  };
}

const delivery = (n: number, extra: Record<string, unknown> = {}) => ({ id: `d${n}`, state: 45, type: 'SEND', trackingNumber: `T${n}`, ...extra });
const page = (from: number, count: number) => {
  const deliveries = Array.from({ length: count }, (_, i) => delivery(from + i));
  return { deliveries, returned: count, bytes: 1000 };
};

function setup(initial: Partial<Fake> = {}, searchImpl?: (n: number) => Promise<unknown>, validateKey: () => Promise<void> = async () => undefined) {
  const row: Fake = {
    id: 'c1', storeId: 's1', status: 'ACTIVE', credentialCiphertext: encryptSecret('KEY-12345678'), lastSyncedAt: null,
    historyImport: running(), ...initial,
  };
  const repository = {
    find: vi.fn(async () => structuredClone(row)),
    write: vi.fn(async (_id: string, state: HistoryImportState) => { row.historyImport = structuredClone(state); }),
    acquireLease: vi.fn(async (_id: string, until: Date) => {
      const s = row.historyImport;
      if (row.status !== 'ACTIVE' || !s || (s.status !== 'RUNNING' && s.status !== 'PAUSED')) return false;
      if (s.leaseUntil && new Date(s.leaseUntil) > NOW) return false;
      row.historyImport = { ...s, leaseUntil: until.toISOString() };
      return true;
    }),
    releaseLease: vi.fn(async () => { if (row.historyImport) row.historyImport = { ...row.historyImport, leaseUntil: undefined }; }),
    listDue: vi.fn(async () => [{ id: row.id, storeId: row.storeId, credentialCiphertext: row.credentialCiphertext }]),
    markReauthRequired: vi.fn(async () => { row.status = 'REAUTH_REQUIRED'; }),
  };
  let calls = 0;
  const client = { searchDeliveries: vi.fn(async () => (searchImpl ? searchImpl(calls++) : { deliveries: [], returned: 0, bytes: 10 })), validateKey: vi.fn(validateKey) };
  const applier = { applyUpdate: vi.fn(async () => ({ shipmentId: 'sh', status: 'DELIVERED' })) };
  const budget = { assertAdmitted: vi.fn(async () => undefined), record: vi.fn(async () => undefined) };
  const service = new BostaHistoryImportService(repository as never, applier as never, client as never, budget as never, () => NOW);
  return { row, repository, client, applier, budget, service };
}

describe('BostaHistoryImportService', () => {
  it('reads page by page, applies each as an IMPORT event, and completes on a short page', async () => {
    const { service, row, applier, client, budget } = setup({}, async (n) => (n === 0 ? page(0, 50) : page(50, 3)));
    await service.runDue();
    expect(client.searchDeliveries).toHaveBeenCalledTimes(2);
    expect(client.searchDeliveries.mock.calls.map((c) => (c as unknown as [unknown, { page: number }])[1].page)).toEqual([0, 1]);
    expect(applier.applyUpdate).toHaveBeenCalledTimes(53);
    expect(applier.applyUpdate).toHaveBeenCalledWith(expect.objectContaining({ source: 'IMPORT', rawState: '45', status: 'DELIVERED', kind: 'FORWARD' }));
    expect(budget.record).toHaveBeenCalledTimes(2);
    expect(row.historyImport).toMatchObject({ status: 'COMPLETED', imported: 53, skipped: 0, pages: 2 });
    expect(row.historyImport?.leaseUntil).toBeUndefined();
    expect(row.historyImport?.completedAt).toBeDefined();
  });

  it('stops, and never says complete, when Bosta ignores the page number', async () => {
    const { service, row, client } = setup({}, async () => page(0, 50));
    await service.runDue();
    expect(client.searchDeliveries).toHaveBeenCalledTimes(2);
    expect(row.historyImport).toMatchObject({ status: 'UNSUPPORTED', imported: 50, pages: 1 });
  });

  it('saves the fee Bosta gives with a past shipment', async () => {
    const { service, applier } = setup({}, async () => ({ deliveries: [delivery(1, { fee: 63.949 })], returned: 1, bytes: 10 }));
    await service.runDue();
    expect(applier.applyUpdate).toHaveBeenCalledWith(expect.objectContaining({ fee: 63.949 }));
  });

  it('skips shipments with no readable state and counts them, inventing nothing', async () => {
    const { service, row, applier } = setup({}, async () => ({
      deliveries: [delivery(1), { id: 'd2', type: 'SEND' }, delivery(3)], returned: 4, bytes: 10,
    }));
    await service.runDue();
    expect(applier.applyUpdate).toHaveBeenCalledTimes(2);
    // one without a state, one Bosta returned that could not be read at all
    expect(row.historyImport).toMatchObject({ status: 'COMPLETED', imported: 2, skipped: 2 });
  });

  it('waits when the daily provider budget is spent: paused, not failed, and the key is not touched', async () => {
    const { service, row, client, budget } = setup();
    const resumeAt = '2026-12-09T00:00:00.000Z';
    budget.assertAdmitted.mockRejectedValueOnce(new AppError('paused', 429, 'PROVIDER_BUDGET_PAUSED', { resumeAt }));
    await service.runDue();
    expect(client.searchDeliveries).not.toHaveBeenCalled();
    expect(row.historyImport).toMatchObject({ status: 'PAUSED', pauseReason: 'BUDGET', pausedUntil: resumeAt, failures: 0 });
    expect(row.status).toBe('ACTIVE');
  });

  it('resumes from the saved page after a crash and never rereads a saved page', async () => {
    let boom = true;
    const { service, row, client, applier } = setup({}, async (n) => (n === 0 ? page(0, 50) : page(50, 10)));
    applier.applyUpdate.mockImplementation(async () => {
      // The second page's first shipment dies, as if the process was killed.
      if (boom && applier.applyUpdate.mock.calls.length === 51) throw new Error('killed');
      return { shipmentId: 'sh', status: 'DELIVERED' };
    });
    await expect(service.runDue()).resolves.toBeDefined();
    expect(row.historyImport).toMatchObject({ status: 'PAUSED', pauseReason: 'PROVIDER', failures: 1, nextPage: 1, imported: 50, pages: 1 });
    expect(row.historyImport?.leaseUntil).toBeUndefined();

    boom = false;
    row.historyImport = { ...row.historyImport!, pausedUntil: undefined };
    await service.runDue();
    const requested = client.searchDeliveries.mock.calls.map((c) => (c as unknown as [unknown, { page: number }])[1].page);
    expect(requested).toEqual([0, 1, 1]);
    expect(row.historyImport).toMatchObject({ status: 'COMPLETED', imported: 60, pages: 2 });
  });

  it.each([['FORBIDDEN', 403], ['NOT_FOUND', 404]] as const)('says UNSUPPORTED, never complete, when the search answers %s', async (kind, status) => {
    const { service, row } = setup({}, async () => { throw new BostaApiError(kind, status); });
    await service.runDue();
    expect(row.historyImport).toMatchObject({ status: 'UNSUPPORTED', imported: 0 });
    expect(row.historyImport?.completedAt).toBeUndefined();
  });

  it('stops and asks for a new key when Bosta rejects the key', async () => {
    const { service, row, repository } = setup(
      {},
      async () => { throw new BostaApiError('INVALID_KEY', 401); },
      async () => { throw new BostaApiError('INVALID_KEY', 401); },
    );
    await service.runDue();
    expect(repository.markReauthRequired).toHaveBeenCalledWith('c1');
    expect(row.historyImport).toMatchObject({ status: 'STOPPED' });
    expect(row.status).toBe('REAUTH_REQUIRED');
  });

  it('keeps the connection when only the search is refused and the key still works', async () => {
    const { service, row, repository } = setup({}, async () => { throw new BostaApiError('INVALID_KEY', 401); });
    await service.runDue();
    expect(repository.markReauthRequired).not.toHaveBeenCalled();
    expect(row.historyImport).toMatchObject({ status: 'UNSUPPORTED' });
    expect(row.status).toBe('ACTIVE');
  });

  it.each(['RATE_LIMITED', 'UNAVAILABLE'] as const)('pauses 15 minutes on %s without counting a failure', async (kind) => {
    const { service, row } = setup({}, async () => { throw new BostaApiError(kind, 503); });
    await service.runDue();
    expect(row.historyImport).toMatchObject({ status: 'PAUSED', pauseReason: 'PROVIDER', failures: 0, pausedUntil: new Date(NOW.getTime() + 15 * 60_000).toISOString() });
  });

  it('fails after three unexpected answers in a row, pausing between them', async () => {
    const { service, row } = setup({}, async () => { throw new BostaApiError('UNEXPECTED'); });
    await service.runDue();
    expect(row.historyImport).toMatchObject({ status: 'PAUSED', failures: 1 });
    row.historyImport = { ...row.historyImport!, pausedUntil: undefined };
    await service.runDue();
    row.historyImport = { ...row.historyImport!, pausedUntil: undefined };
    await service.runDue();
    expect(row.historyImport).toMatchObject({ status: 'FAILED', failures: 3 });
  });

  it('does not run twice at once: a held lease means no reads', async () => {
    const { service, client } = setup({ historyImport: running({ leaseUntil: new Date(NOW.getTime() + 60_000).toISOString() }) });
    await service.runDue();
    expect(client.searchDeliveries).not.toHaveBeenCalled();
  });

  it('starts a gap that was queued behind the history once the history ends', async () => {
    const queued = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const { service, row, client } = setup({ historyImport: running({ queuedGapFrom: queued }) }, async () => ({ deliveries: [], returned: 0, bytes: 10 }));
    await service.runDue();
    expect(client.searchDeliveries).toHaveBeenCalledTimes(1);
    expect(row.historyImport).toMatchObject({ kind: 'GAP', status: 'RUNNING', from: queued, nextPage: 0 });
    expect(row.historyImport?.queuedGapFrom).toBeUndefined();
  });

  describe('start', () => {
    it('needs a connection', async () => {
      const none = setup({ status: 'DISCONNECTED' });
      await expect(none.service.start('s1')).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    });

    it('begins a 12 month history the first time, clamps months, and reports progress without internals', async () => {
      const { service } = setup({ historyImport: null }, async (n) => page(n * 50, 50));
      const progress = await service.start('s1', { months: 999 });
      expect(progress).toMatchObject({ kind: 'HISTORY', status: 'RUNNING', imported: 5 * 50 });
      expect(JSON.stringify(progress)).not.toContain('leaseUntil');
      const from = new Date(progress!.from).getTime();
      expect(Math.round((NOW.getTime() - from) / DAY)).toBe(36 * 30);
    });

    it('does not restart a paused import that is still waiting', async () => {
      const pausedUntil = new Date(NOW.getTime() + 3_600_000).toISOString();
      const { service, client, row } = setup({ historyImport: running({ status: 'PAUSED', pauseReason: 'BUDGET', pausedUntil, nextPage: 4 }) });
      const progress = await service.start('s1');
      expect(client.searchDeliveries).not.toHaveBeenCalled();
      expect(progress).toMatchObject({ status: 'PAUSED', pauseReason: 'BUDGET', pausedUntil });
      expect(row.historyImport?.nextPage).toBe(4);
    });

    it('continues a stopped import from where it was', async () => {
      const { service, client } = setup({ historyImport: running({ status: 'STOPPED', nextPage: 7 }) }, async (n) => page(n * 50, 50));
      await service.start('s1');
      expect(client.searchDeliveries.mock.calls[0]![1]).toMatchObject({ page: 7 });
    });
  });

  describe('onConnected', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    it('starts the history on the first connection', async () => {
      const { service, row, client } = setup({ historyImport: null });
      await service.onConnected('s1', null);
      await settle();
      expect(client.searchDeliveries).toHaveBeenCalled();
      expect(row.historyImport).toMatchObject({ kind: 'HISTORY', status: 'COMPLETED' });
    });

    it('catches up on the time away when reconnecting after a finished import, with a one day margin', async () => {
      const last = new Date(NOW.getTime() - 5 * DAY);
      const { service, row } = setup({ historyImport: running({ status: 'COMPLETED', completedAt: NOW.toISOString() }) });
      await service.onConnected('s1', last);
      await settle();
      expect(row.historyImport).toMatchObject({ kind: 'GAP', from: new Date(last.getTime() - DAY).toISOString(), status: 'COMPLETED' });
    });

    it('ignores a short absence', async () => {
      const { service, client } = setup({ historyImport: running({ status: 'COMPLETED' }) });
      await service.onConnected('s1', new Date(NOW.getTime() - 10 * 60_000));
      await settle();
      expect(client.searchDeliveries).not.toHaveBeenCalled();
    });

    it('resumes a stopped history and queues the gap behind it', async () => {
      const last = new Date(NOW.getTime() - 5 * DAY);
      const { service, row } = setup({ historyImport: running({ status: 'STOPPED', nextPage: 3 }) }, async (n) => page(n * 50, 50));
      await service.onConnected('s1', last);
      await settle();
      expect(row.historyImport).toMatchObject({ status: 'RUNNING', queuedGapFrom: new Date(last.getTime() - DAY).toISOString() });
      expect(row.historyImport!.nextPage).toBeGreaterThan(3);
    });

    it('only records the gap while an import is already running', async () => {
      const last = new Date(NOW.getTime() - 5 * DAY);
      const { service, row, client } = setup({ historyImport: running() });
      await service.onConnected('s1', last);
      await settle();
      expect(client.searchDeliveries).not.toHaveBeenCalled();
      expect(row.historyImport).toMatchObject({ status: 'RUNNING', queuedGapFrom: new Date(last.getTime() - DAY).toISOString() });
    });

    it('never throws, even when the import cannot be set up', async () => {
      const { service, repository } = setup();
      repository.find.mockRejectedValueOnce(new Error('db down'));
      await expect(service.onConnected('s1', null)).resolves.toBeUndefined();
    });
  });

  it('disconnect stops a running import and keeps its place', async () => {
    const { service, row } = setup({ historyImport: running({ nextPage: 9, leaseUntil: NOW.toISOString() }) });
    await service.onDisconnected('s1');
    expect(row.historyImport).toMatchObject({ status: 'STOPPED', nextPage: 9 });
    expect(row.historyImport?.leaseUntil).toBeUndefined();
  });
});
