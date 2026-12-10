import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import {
  anySelectedAccountsSelect,
  anySelectedCatalogsSelect,
  clearSelection,
  hasSelectedAccount,
  selectedAccountIdsOf,
  selectedCatalogIdsOf,
  setSelectedAccounts,
  setSelectedCatalogs,
} from '../../../src/modules/ad-connections/ad-selection.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const stores: string[] = [];

async function store() {
  const key = randomUUID();
  const created = await prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${key}`,
      name: 'Selection test',
      myshopifyDomain: `selection-${key}.myshopify.com`,
      currencyCode: 'USD',
      ianaTimezone: 'UTC',
    },
  });
  stores.push(created.id);
  return created;
}

async function metaConnection(storeId: string, accountIds: string[], catalogIds: string[] = []) {
  const connection = await prisma.adConnection.create({
    data: { storeId, provider: 'META', accessTokenCiphertext: 'x', apiVersion: 'v26.0' },
  });
  for (const id of accountIds) {
    await prisma.metaAdAccount.create({
      data: { storeId, adConnectionId: connection.id, metaAccountId: id, name: id, currency: 'USD' },
    });
  }
  for (const id of catalogIds) {
    await prisma.metaProductCatalog.create({
      data: { storeId, adConnectionId: connection.id, metaCatalogId: id, name: id },
    });
  }
  return connection;
}

async function read(connectionId: string) {
  const row = await prisma.adConnection.findUniqueOrThrow({
    where: { id: connectionId },
    select: { ...anySelectedAccountsSelect, ...anySelectedCatalogsSelect },
  });
  return { accounts: selectedAccountIdsOf(row).sort(), catalogs: selectedCatalogIdsOf(row).sort() };
}

afterEach(async () => {
  for (const id of stores.splice(0)) {
    await prisma.metaAdAccount.deleteMany({ where: { storeId: id } });
    await prisma.metaProductCatalog.deleteMany({ where: { storeId: id } });
    await prisma.tikTokAdvertiser.deleteMany({ where: { storeId: id } });
    await prisma.adConnection.deleteMany({ where: { storeId: id } });
    await prisma.store.delete({ where: { id } });
  }
});

describeDatabase('ad account and catalog selection', () => {
  it('starts with nothing selected and replaces the selection as a whole', async () => {
    const { id: storeId } = await store();
    const connection = await metaConnection(storeId, ['act_1', 'act_2', 'act_3'], ['cat_1', 'cat_2']);
    expect(await read(connection.id)).toEqual({ accounts: [], catalogs: [] });

    await setSelectedAccounts(prisma, 'META', connection.id, ['act_1', 'act_2']);
    await setSelectedCatalogs(prisma, 'META', connection.id, ['cat_2']);
    expect(await read(connection.id)).toEqual({ accounts: ['act_1', 'act_2'], catalogs: ['cat_2'] });

    // A new selection replaces the old one: act_1 is deselected, not left behind.
    await setSelectedAccounts(prisma, 'META', connection.id, ['act_2', 'act_3']);
    expect((await read(connection.id)).accounts).toEqual(['act_2', 'act_3']);
  });

  it('can only select accounts that exist, so a selection never points at nothing', async () => {
    const { id: storeId } = await store();
    const connection = await metaConnection(storeId, ['act_1']);
    await setSelectedAccounts(prisma, 'META', connection.id, ['act_1', 'act_missing']);
    expect((await read(connection.id)).accounts).toEqual(['act_1']);
  });

  it('keeps one connection\'s selection separate from another store\'s and from another channel', async () => {
    const first = await store();
    const second = await store();
    const a = await metaConnection(first.id, ['act_1']);
    const b = await metaConnection(second.id, ['act_1']);
    const tiktok = await prisma.adConnection.create({
      data: { storeId: first.id, provider: 'TIKTOK', accessTokenCiphertext: 'x', apiVersion: 'v1.3' },
    });
    await prisma.tikTokAdvertiser.create({
      data: { storeId: first.id, adConnectionId: tiktok.id, advertiserId: 'adv_1', name: 'adv' },
    });

    await setSelectedAccounts(prisma, 'META', a.id, ['act_1']);
    await setSelectedAccounts(prisma, 'TIKTOK', tiktok.id, ['adv_1']);
    expect((await read(a.id)).accounts).toEqual(['act_1']);
    expect((await read(b.id)).accounts).toEqual([]);
    expect((await read(tiktok.id)).accounts).toEqual(['adv_1']);

    await clearSelection(prisma, 'META', a.id);
    expect((await read(a.id)).accounts).toEqual([]);
    // Clearing one channel never touches the other channel of the same store.
    expect((await read(tiktok.id)).accounts).toEqual(['adv_1']);
  });

  it('lets a query ask whether a connection has any selected account', async () => {
    const { id: storeId } = await store();
    const connection = await metaConnection(storeId, ['act_1']);
    const configured = () =>
      prisma.adConnection.count({ where: { id: connection.id, ...hasSelectedAccount } });
    expect(await configured()).toBe(0);
    await setSelectedAccounts(prisma, 'META', connection.id, ['act_1']);
    expect(await configured()).toBe(1);
  });
});
