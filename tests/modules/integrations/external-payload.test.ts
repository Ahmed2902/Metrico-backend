import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../../src/config/env.js';
import {
  cleanupExternalPayloads,
  recordExternalPayload,
} from '../../../src/modules/integrations/external-payload.js';

const db = new PGlite();
const now = new Date('2026-11-07T12:00:00Z');
const executeRaw = vi.fn(async (parts: TemplateStringsArray, ...values: unknown[]) => {
  const sql = parts.reduce(
    (out, part, index) => out + part + (index < values.length ? `$${index + 1}` : ''),
    '',
  );
  return (await db.query(sql, values)).affectedRows ?? 0;
});
const client = { $executeRaw: executeRaw } as never;
const input = {
  provider: 'SHOPIFY' as const,
  resourceType: 'ProductsPage',
  apiVersion: '2026-07',
  payload: { large: 'duplicate response' },
};

beforeAll(async () => {
  await db.exec(`CREATE TABLE "ExternalPayload"(id int PRIMARY KEY, "receivedAt" timestamp NOT NULL, payload jsonb, "syncRunId" int, "webhookDeliveryId" int);
    CREATE TABLE "SyncRun"(id int PRIMARY KEY, status text, "finishedAt" timestamp, "activeQueueKey" text, "leaseToken" text, "leaseExpiresAt" timestamp);
    INSERT INTO "SyncRun" VALUES
      (1,'SUCCEEDED','2026-09-01',NULL,NULL,NULL),
      (2,'RUNNING',NULL,NULL,NULL,NULL),
      (3,'FAILED','2026-09-01',NULL,NULL,NULL),
      (4,'FAILED','2026-09-01','queued','lease',NULL),
      (5,'PARTIAL','2026-09-01',NULL,NULL,NULL),
      (6,'FAILED','2026-11-07',NULL,NULL,NULL);
    CREATE TABLE "WebhookDelivery"(id int PRIMARY KEY, payload jsonb);
    INSERT INTO "WebhookDelivery" VALUES (1,'{"neededForRetry":true}');`);
});
beforeEach(async () => {
  env.EXTERNAL_PAYLOAD_LOGGING_ENABLED = false;
  executeRaw.mockClear();
  await db.exec('TRUNCATE "ExternalPayload"');
});
afterAll(async () => {
  env.EXTERNAL_PAYLOAD_LOGGING_ENABLED = false;
  await db.close();
});

describe('optional raw provider debugging', () => {
  it('does not access the database when logging is disabled', async () => {
    const disconnected = {
      get externalPayload(): never {
        throw new Error('Database must not be accessed');
      },
    };
    expect(await recordExternalPayload(disconnected, input)).toBeNull();
  });
  it('returns only the inserted id when debugging is enabled', async () => {
    env.EXTERNAL_PAYLOAD_LOGGING_ENABLED = true;
    const create = vi.fn().mockResolvedValue({ id: 'payload-1' });
    await recordExternalPayload({ externalPayload: { create } } as never, input);
    expect(create).toHaveBeenCalledWith({ data: input, select: { id: true } });
  });
  it('prunes old diagnostics when disabled and leaves recent copies and the durable webhook inbox untouched', async () => {
    await db.exec(
      `INSERT INTO "ExternalPayload"(id,"receivedAt",payload) VALUES (1,'2026-09-01','{}'),(2,'2026-11-07 11:59','{}');`,
    );
    expect(await cleanupExternalPayloads(client, now)).toBe(1);
    expect((await db.query('SELECT id FROM "ExternalPayload"')).rows).toEqual([{ id: 2 }]);
    expect((await db.query('SELECT payload FROM "WebhookDelivery"')).rows).toEqual([
      { payload: { neededForRetry: true } },
    ]);
  });
  it('retains the last seven days of debug copies, including the cutoff boundary', async () => {
    env.EXTERNAL_PAYLOAD_LOGGING_ENABLED = true;
    await db.exec(
      `INSERT INTO "ExternalPayload"(id,"receivedAt",payload) VALUES (1,'2026-10-31 11:59:59','{}'),(2,'2026-10-31 12:00:00','{}'),(3,'2026-11-07 11:59','{}');`,
    );
    expect(await cleanupExternalPayloads(client, now)).toBe(1);
    expect((await db.query('SELECT id FROM "ExternalPayload" ORDER BY id')).rows).toEqual([
      { id: 2 },
      { id: 3 },
    ]);
  });
  it('prunes only finished inactive imports and preserves webhooks, leases and recent failures', async () => {
    await db.exec(`INSERT INTO "ExternalPayload" VALUES
      (1,'2026-09-01','{}',1,NULL),(2,'2026-09-01','{}',2,NULL),
      (3,'2026-09-01','{}',3,NULL),(4,'2026-09-01','{}',NULL,1),
      (5,'2026-09-01','{}',4,NULL),(6,'2026-09-01','{}',5,NULL),
      (7,'2026-09-01','{}',6,NULL);`);
    expect(await cleanupExternalPayloads(client, now)).toBe(3);
    expect((await db.query('SELECT id FROM "ExternalPayload" ORDER BY id')).rows).toEqual([
      { id: 2 },
      { id: 4 },
      { id: 5 },
      { id: 7 },
    ]);
  });
  it('bounds each maintenance run and drains the remainder on the next run', async () => {
    await db.exec(
      `INSERT INTO "ExternalPayload"(id,"receivedAt",payload) SELECT n,'2026-09-01','{}' FROM generate_series(1,11001) n;`,
    );
    expect(await cleanupExternalPayloads(client, now)).toBe(10000);
    expect(executeRaw).toHaveBeenCalledTimes(10);
    expect(await cleanupExternalPayloads(client, now)).toBe(1001);
    expect((await db.query('SELECT * FROM "ExternalPayload"')).rows).toHaveLength(0);
  });
});
