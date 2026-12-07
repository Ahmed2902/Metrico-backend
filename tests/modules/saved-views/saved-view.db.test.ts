import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { SavedViewService } from '../../../src/modules/saved-views/saved-view.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];

afterEach(async () => {
  for (const id of storeIds.splice(0)) await prisma.store.delete({ where: { id } });
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } });
});

async function user(label: string) {
  const u = await prisma.user.create({ data: { email: `${label}-${randomUUID()}@example.com` } as never });
  userIds.push(u.id);
  return u.id;
}
async function store() {
  const unique = randomUUID();
  const s = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Views', myshopifyDomain: `sv-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(s.id);
  return s.id;
}

describeDatabase('saved views with a real database (AHM-216)', () => {
  it('personal views are invisible to other members; team views are shared; params round-trip', async () => {
    const storeId = await store();
    const ana = { userId: await user('ana'), role: 'ANALYST' as const };
    const boss = { userId: await user('boss'), role: 'OWNER' as const };
    const service = new SavedViewService();

    const mine = await service.create(storeId, ana, { name: 'My ads', area: 'ADS', visibility: 'PERSONAL', params: { days: 30, channel: ['meta', 'tiktok'], compare: true } });
    const shared = await service.create(storeId, ana, { name: 'Weekly', area: 'ADS', visibility: 'TEAM', params: { days: 7 } });

    expect(mine.params).toEqual({ days: 30, channel: ['meta', 'tiktok'], compare: true });
    expect(mine.query).toBe('days=30&channel=meta&channel=tiktok&compare=true');

    expect((await service.list(storeId, ana)).views.map((v) => v.name).sort()).toEqual(['My ads', 'Weekly']);
    expect((await service.list(storeId, boss)).views.map((v) => v.name)).toEqual(['Weekly']);
    await expect(service.get(storeId, boss, mine.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.remove(storeId, boss, mine.id)).rejects.toMatchObject({ statusCode: 404 });

    // The owner role may edit and delete the team view, but not move it back to personal.
    await expect(service.update(storeId, boss, shared.id, { name: 'Weekly review' })).resolves.toMatchObject({ name: 'Weekly review' });
    await expect(service.update(storeId, boss, shared.id, { visibility: 'PERSONAL' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.remove(storeId, boss, shared.id)).resolves.toEqual({ deleted: true });
    expect((await service.list(storeId, ana, 'ADS')).views.map((v) => v.name)).toEqual(['My ads']);
  });

  it('names are unique per place, ignoring case, and two people may each have a personal view of the same name', async () => {
    const storeId = await store();
    const ana = { userId: await user('ana'), role: 'ANALYST' as const };
    const ben = { userId: await user('ben'), role: 'ANALYST' as const };
    const service = new SavedViewService();
    await service.create(storeId, ana, { name: 'Top', area: 'MONEY', visibility: 'PERSONAL', params: {} });
    await expect(service.create(storeId, ana, { name: 'top', area: 'MONEY', visibility: 'PERSONAL', params: {} })).rejects.toMatchObject({ code: 'SAVED_VIEW_NAME_TAKEN' });
    await expect(service.create(storeId, ben, { name: 'Top', area: 'MONEY', visibility: 'PERSONAL', params: {} })).resolves.toMatchObject({ name: 'Top' });
    await service.create(storeId, ana, { name: 'Team top', area: 'MONEY', visibility: 'TEAM', params: {} });
    await expect(service.create(storeId, ben, { name: 'TEAM TOP', area: 'MONEY', visibility: 'TEAM', params: {} })).rejects.toMatchObject({ code: 'SAVED_VIEW_NAME_TAKEN' });
  });

  it('deleting the store removes its views', async () => {
    const storeId = await store();
    const ana = { userId: await user('ana'), role: 'ANALYST' as const };
    await new SavedViewService().create(storeId, ana, { name: 'Gone', area: 'ORDERS', visibility: 'TEAM', params: {} });
    await prisma.store.delete({ where: { id: storeId } });
    storeIds.pop();
    expect(await prisma.savedView.count({ where: { storeId } })).toBe(0);
  });
});
