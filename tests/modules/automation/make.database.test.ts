import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import { MakeMetaService } from '../../../src/modules/automation/make.service.js';

const db = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const stores: string[] = [];
afterEach(async () => {
  if (stores.length) await prisma.store.deleteMany({ where: { id: { in: stores.splice(0) } } });
});
async function store() {
  const id = randomUUID();
  await prisma.store.create({
    data: {
      id,
      shopifyShopId: id,
      name: 'Make budget test',
      myshopifyDomain: `${id}.myshopify.com`,
      currencyCode: 'USD',
      ianaTimezone: 'UTC',
    },
  });
  stores.push(id);
  return id;
}
db('Make budgets across API replicas', () => {
  it('never exceeds a concurrent daily limit and isolates merchants and operation kinds', async () => {
    const a = await store(),
      b = await store(),
      one = new MakeMetaService(),
      two = new MakeMetaService();
    const attempts = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) => (i % 2 ? one : two).reserve(a, 'insights', 3)),
    );
    expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    await expect(two.reserve(b, 'insights', 3)).resolves.toBeUndefined();
    await expect(one.reserve(a, 'capi', 1)).resolves.toBeUndefined();
    await expect(two.reserve(a, 'capi', 1)).rejects.toMatchObject({ code: 'MAKE_DAILY_LIMIT' });
    const usage = await prisma.makeMetaBudget.findMany({ where: { storeId: a } });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ insightsAttempts: 3, capiAttempts: 1 });
  });
});
