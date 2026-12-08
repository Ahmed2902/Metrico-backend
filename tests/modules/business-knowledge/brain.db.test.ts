import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BrainService } from '../../../src/modules/business-knowledge/brain.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];
let clock = new Date('2026-12-01T10:00:00.000Z');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Brain', myshopifyDomain: `brain-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const user = await prisma.user.create({ data: { email: `brain-${unique}@example.test`, name: 'Mona' } });
  userIds.push(user.id);
  return { storeId: store.id, userId: user.id };
}
afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.businessBrainHistory.deleteMany({ where: { storeId } });
    await prisma.businessBrainSection.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } });
});

describeDatabase('Business Brain with a real database (AHM-174)', () => {
  const service = () => new BrainService(undefined, () => clock);

  it('reads empty defaults, then keeps every change in history with who, when and the previous value', async () => {
    const { storeId, userId } = await setup();
    const empty = await service().read(storeId);
    expect(empty.sections.GOALS).toMatchObject({ version: 0, value: { targetMarginPercent: null } });
    expect(empty.currencyCode).toBe('EGP');

    const first = await service().update(storeId, userId, 'GOALS', { targetMarginPercent: 30, targetRoas: 3 });
    expect(first).toMatchObject({ version: 1, changed: true });
    const second = await service().update(storeId, userId, 'GOALS', { targetMarginPercent: 35, targetRoas: 3 });
    expect(second).toMatchObject({ version: 2, changed: true });
    const same = await service().update(storeId, userId, 'GOALS', { targetMarginPercent: 35, targetRoas: 3 });
    expect(same).toMatchObject({ version: 2, changed: false });

    const history = await service().history(storeId, 'GOALS', 10);
    expect(history.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(history.versions[0]).toMatchObject({ changedByUserId: userId, previousValue: expect.objectContaining({ targetMarginPercent: 30 }), value: expect.objectContaining({ targetMarginPercent: 35 }) });
    expect(history.versions[1]!.previousValue).toBeNull();
    // The name of who changed it comes with the row (the test user is called Mona).
    expect(history.versions.map((v) => v.changedByName)).toEqual(['Mona', 'Mona']);
  });

  it('refuses a stale edit with a conflict, and cross-store reads see nothing', async () => {
    const a = await setup();
    const b = await setup();
    await service().update(a.storeId, a.userId, 'RULES', { items: [{ text: 'Never discount the hero tee' }] });
    await expect(service().update(a.storeId, a.userId, 'RULES', { items: [] }, 0)).rejects.toMatchObject({ code: 'BRAIN_VERSION_CONFLICT', statusCode: 409 });
    expect((await service().read(b.storeId)).sections.RULES.version).toBe(0);
    expect((await service().history(b.storeId, 'RULES', 10)).versions).toEqual([]);
  });

  it('stamps notes with the author and date, and keeps them when someone else edits another note', async () => {
    const a = await setup();
    const note = await service().update(a.storeId, a.userId, 'NOTES', { items: [{ text: 'Ramadan sale starts the 8th' }] });
    const stored = (note.value as { items: Array<{ id: string; authorUserId: string; authorName: string; createdAt: string }> }).items[0]!;
    expect(stored).toMatchObject({ authorUserId: a.userId, authorName: 'Mona', createdAt: '2026-12-01T10:00:00.000Z' });
    clock = new Date('2026-12-05T10:00:00.000Z');
    const other = await setup();
    void other;
    const next = await service().update(a.storeId, null, 'NOTES', { items: [{ id: stored.id, text: 'Ramadan sale starts the 9th' }, { text: 'Second note' }] });
    const items = (next.value as { items: Array<{ id: string; text: string; authorUserId: string | null; createdAt: string }> }).items;
    expect(items[0]).toMatchObject({ id: stored.id, text: 'Ramadan sale starts the 9th', authorUserId: a.userId, createdAt: '2026-12-01T10:00:00.000Z' });
    expect(items[1]).toMatchObject({ text: 'Second note', authorUserId: null, createdAt: '2026-12-05T10:00:00.000Z' });
  });

  it('only accepts products from this store in product facts, once each', async () => {
    const a = await setup();
    const b = await setup();
    const own = await prisma.product.create({ data: { storeId: a.storeId, shopifyProductId: `p-${randomUUID()}`, title: 'Tee', status: 'ACTIVE' } });
    const foreign = await prisma.product.create({ data: { storeId: b.storeId, shopifyProductId: `p-${randomUUID()}`, title: 'Hat', status: 'ACTIVE' } });
    await expect(service().update(a.storeId, a.userId, 'PRODUCT_FACTS', { items: [{ productId: foreign.id, facts: 'x' }] })).rejects.toMatchObject({ code: 'BRAIN_PRODUCT_NOT_FOUND' });
    await expect(service().update(a.storeId, a.userId, 'PRODUCT_FACTS', { items: [{ productId: own.id }, { productId: own.id }] })).rejects.toMatchObject({ code: 'BRAIN_DUPLICATE_PRODUCT' });
    const ok = await service().update(a.storeId, a.userId, 'PRODUCT_FACTS', { items: [{ productId: own.id, hero: true, facts: 'Cotton, runs small' }] });
    expect(ok.version).toBe(1);
    await prisma.product.deleteMany({ where: { storeId: b.storeId } });
  });

  it('rejects personal data in personas through the service', async () => {
    const a = await setup();
    await expect(service().update(a.storeId, a.userId, 'PERSONAS', { items: [{ name: 'Sara', description: 'sara@example.com buys often' }] })).rejects.toMatchObject({ code: 'BRAIN_INVALID_VALUE' });
    expect((await service().read(a.storeId)).sections.PERSONAS.version).toBe(0);
  });

  it('two writers racing on the first version: one wins, the other gets a conflict', async () => {
    const a = await setup();
    const results = await Promise.allSettled([
      service().update(a.storeId, a.userId, 'RULES', { items: [{ text: 'one' }] }, 0),
      service().update(a.storeId, a.userId, 'RULES', { items: [{ text: 'two' }] }, 0),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await service().read(a.storeId)).sections.RULES.version).toBe(1);
  });
});
