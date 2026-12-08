import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { bostaConnectionRepository } from '../../../src/modules/bosta/connection/bosta-connection.repository.js';
import { BostaConnectionService } from '../../../src/modules/bosta/connection/bosta-connection.service.js';
import { BostaHistoryImportService } from '../../../src/modules/bosta/history/bosta-history-import.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const flags = { isEnabled: async () => true } as never;
const budget = { assertAdmitted: async () => undefined, record: async () => undefined } as never;

async function newStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${unique}`,
      name: 'Bosta history import test',
      myshopifyDomain: `bosta-history-${unique}.myshopify.com`,
      currencyCode: 'EGP',
      ianaTimezone: 'Africa/Cairo',
    },
  });
  storeIds.push(store.id);
  return store;
}

function connections(importer: unknown) {
  return new BostaConnectionService(undefined, flags, { validateKey: async () => undefined } as never, importer as never);
}

const delivery = (n: number, state = 45) => ({
  id: `imp-${n}`,
  state,
  type: 'SEND',
  trackingNumber: `TRK${n}`,
  businessReference: `#${1000 + n}`,
  updatedAt: new Date(Date.UTC(2026, 10, 1, 10, n % 60)),
});
const page = (from: number, count: number) => ({ deliveries: Array.from({ length: count }, (_, i) => delivery(from + i)), returned: count, bytes: 1000 });

async function purge(storeId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
    await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
    await tx.courierShipment.deleteMany({ where: { storeId } });
    await tx.courierConnection.deleteMany({ where: { storeId } });
    await tx.store.delete({ where: { id: storeId } });
  });
}

afterEach(async () => {
  for (const id of storeIds.splice(0)) await purge(id);
});

describeDatabase('Bosta history import (AHM-207)', () => {
  it('survives a kill mid-way and resumes with no duplicate shipments or events', async () => {
    const store = await newStore();
    await connections({ onConnected: async () => undefined, onDisconnected: async () => undefined }).connect(store.id, 'KEY-12345678');

    // Page 0 has 50 shipments, page 1 has 30; the first run dies halfway through page 1.
    const searches: number[] = [];
    const client = { searchDeliveries: vi.fn(async (_auth: unknown, request: { page: number }) => { searches.push(request.page); return request.page === 0 ? page(0, 50) : page(50, 30); }) };
    const failures = { after: 50 + 12 };
    const service = new BostaHistoryImportService(undefined, undefined, client as never, budget, flags);
    const realApply = (service as unknown as { shipments: { applyUpdate: (u: unknown) => Promise<unknown> } }).shipments;
    const original = realApply.applyUpdate.bind(realApply);
    let applied = 0;
    realApply.applyUpdate = async (update: unknown) => {
      if (applied++ === failures.after) throw new Error('process killed');
      return original(update);
    };

    await service.start(store.id);
    // 12 shipments of page 1 were written, the page was not checkpointed.
    expect(await prisma.courierShipment.count({ where: { storeId: store.id } })).toBe(50 + 12);
    expect((await service.progress(store.id))).toMatchObject({ status: 'PAUSED', imported: 50, pages: 1 });

    realApply.applyUpdate = original;
    // The wait is over (a worker would pick it up then); continuing must resume at the saved page.
    await prisma.$executeRaw`UPDATE "CourierConnection" SET settings = jsonb_set(settings, '{historyImport,pausedUntil}', to_jsonb(${new Date(Date.now() - 1000).toISOString()}::text)) WHERE "storeId" = ${store.id}::uuid`;
    await service.start(store.id);

    expect(searches).toEqual([0, 1, 1]);
    expect(await prisma.courierShipment.count({ where: { storeId: store.id } })).toBe(80);
    expect(await prisma.courierShipmentEvent.count({ where: { storeId: store.id } })).toBe(80);
    expect(await prisma.courierShipmentEvent.count({ where: { storeId: store.id, source: 'IMPORT' } })).toBe(80);
    expect(await service.progress(store.id)).toMatchObject({ status: 'COMPLETED', imported: 80, pages: 2 });
  });

  it('a second import over the same window adds nothing', async () => {
    const store = await newStore();
    await connections({ onConnected: async () => undefined, onDisconnected: async () => undefined }).connect(store.id, 'KEY-12345678');
    const client = { searchDeliveries: vi.fn(async () => page(0, 10)) };
    const service = new BostaHistoryImportService(undefined, undefined, client as never, budget, flags);
    await service.start(store.id);
    await service.start(store.id);
    expect(await prisma.courierShipment.count({ where: { storeId: store.id } })).toBe(10);
    expect(await prisma.courierShipmentEvent.count({ where: { storeId: store.id } })).toBe(10);
  });

  it('two runs at once never read the same page', async () => {
    const store = await newStore();
    await connections({ onConnected: async () => undefined, onDisconnected: async () => undefined }).connect(store.id, 'KEY-12345678');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const client = { searchDeliveries: vi.fn(async () => { await gate; return page(0, 3); }) };
    const service = new BostaHistoryImportService(undefined, undefined, client as never, budget, flags);
    await (service as unknown as { repository: { write: (id: string, s: unknown) => Promise<void> } }).repository.write(
      (await prisma.courierConnection.findFirstOrThrow({ where: { storeId: store.id } })).id,
      { kind: 'HISTORY', status: 'RUNNING', from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date().toISOString(), nextPage: 0, imported: 0, skipped: 0, pages: 0, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), failures: 0 },
    );
    const first = service.runDue();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await service.runDue();
    release();
    await first;
    expect(client.searchDeliveries).toHaveBeenCalledTimes(1);
  });

  it('keeps the progress and verification when the key is reconnected or the connection is disconnected', async () => {
    const store = await newStore();
    const service = connections({ onConnected: async () => undefined, onDisconnected: async () => undefined });
    await service.connect(store.id, 'KEY-12345678');
    const row = await prisma.courierConnection.findFirstOrThrow({ where: { storeId: store.id } });
    const state = { kind: 'HISTORY', status: 'RUNNING', from: '2026-01-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', nextPage: 4, imported: 200, skipped: 1, pages: 4, startedAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', failures: 0 };
    await prisma.$executeRaw`UPDATE "CourierConnection" SET settings = jsonb_set(settings, '{historyImport}', ${JSON.stringify(state)}::jsonb) WHERE id = ${row.id}::uuid`;

    await service.connect(store.id, 'KEY-NEW-12345678');
    let settings = (await prisma.courierConnection.findUniqueOrThrow({ where: { id: row.id } })).settings as Record<string, unknown>;
    expect(settings.historyImport).toMatchObject({ nextPage: 4, imported: 200 });
    expect(typeof settings.verifiedAt).toBe('string');
    expect((await service.status(store.id))).toMatchObject({ historyImport: { status: 'RUNNING', imported: 200, pages: 4 } });

    await service.disconnect(store.id);
    settings = (await prisma.courierConnection.findUniqueOrThrow({ where: { id: row.id } })).settings as Record<string, unknown>;
    expect(settings).toEqual({ historyImport: expect.objectContaining({ nextPage: 4 }) });
    expect(await bostaConnectionRepository.find(store.id)).toMatchObject({ status: 'DISCONNECTED' });
  });

  it('a stopped import resumes on reconnect and a gap is read from the last sync', async () => {
    const store = await newStore();
    const real = new BostaHistoryImportService(undefined, undefined, { searchDeliveries: vi.fn(async () => page(0, 2)) } as never, budget, flags);
    const service = connections(real);
    await service.connect(store.id, 'KEY-12345678');
    await vi.waitFor(async () => expect(await real.progress(store.id)).toMatchObject({ status: 'COMPLETED' }));
    await service.disconnect(store.id);
    const lastSync = new Date(Date.now() - 4 * 86_400_000);
    await prisma.courierConnection.updateMany({ where: { storeId: store.id }, data: { lastSyncedAt: lastSync } });
    await service.connect(store.id, 'KEY-12345678');
    await vi.waitFor(async () => expect(await real.progress(store.id)).toMatchObject({ kind: 'GAP', status: 'COMPLETED' }));
    const progress = await real.progress(store.id);
    expect(new Date(progress!.from).getTime()).toBe(lastSync.getTime() - 86_400_000);
  });
});
