import type { AdvertisingProvider, Prisma } from '../../generated/prisma/client.js';
import type { prisma } from '../../lib/prisma.js';

/**
 * Which accounts and catalogs a merchant picked is a `selected` flag on each account / catalog row,
 * not a list of ids on the connection. These helpers are the only place that knows which table
 * holds the rows for which channel.
 */
type Db = Prisma.TransactionClient | typeof prisma;

const SELECTED = { where: { selected: true } } as const;

/** Prisma `select` fragments that load the selected ids of one channel (or of all, for generic code). */
export const selectedAccountsSelect = {
  META: { metaAdAccounts: { ...SELECTED, select: { metaAccountId: true } } },
  TIKTOK: { tiktokAdvertisers: { ...SELECTED, select: { advertiserId: true } } },
  GOOGLE_ADS: { googleCustomers: { ...SELECTED, select: { customerId: true } } },
} as const;

export const selectedCatalogsSelect = {
  META: { metaCatalogs: { ...SELECTED, select: { metaCatalogId: true } } },
  TIKTOK: { tiktokCatalogs: { ...SELECTED, select: { tiktokCatalogId: true } } },
} as const;

/** Every channel at once, for code that handles connections of any provider. */
export const anySelectedAccountsSelect = {
  ...selectedAccountsSelect.META,
  ...selectedAccountsSelect.TIKTOK,
  ...selectedAccountsSelect.GOOGLE_ADS,
} as const;

export const anySelectedCatalogsSelect = {
  ...selectedCatalogsSelect.META,
  ...selectedCatalogsSelect.TIKTOK,
} as const;

type SelectedRows = {
  metaAdAccounts?: ReadonlyArray<{ metaAccountId: string }>;
  tiktokAdvertisers?: ReadonlyArray<{ advertiserId: string }>;
  googleCustomers?: ReadonlyArray<{ customerId: string }>;
  metaCatalogs?: ReadonlyArray<{ metaCatalogId: string }>;
  tiktokCatalogs?: ReadonlyArray<{ tiktokCatalogId: string }>;
};

/** Provider ids of the selected accounts on a connection row loaded with a `selected*Select` fragment. */
export function selectedAccountIdsOf(row: SelectedRows | null | undefined): string[] {
  if (!row) return [];
  return [
    ...(row.metaAdAccounts ?? []).map((account) => account.metaAccountId),
    ...(row.tiktokAdvertisers ?? []).map((account) => account.advertiserId),
    ...(row.googleCustomers ?? []).map((account) => account.customerId),
  ];
}

export function selectedCatalogIdsOf(row: SelectedRows | null | undefined): string[] {
  if (!row) return [];
  return [
    ...(row.metaCatalogs ?? []).map((catalog) => catalog.metaCatalogId),
    ...(row.tiktokCatalogs ?? []).map((catalog) => catalog.tiktokCatalogId),
  ];
}

/** Relation filter: the connection has at least one selected account. */
export const hasSelectedAccount = {
  OR: [
    { metaAdAccounts: { some: { selected: true } } },
    { tiktokAdvertisers: { some: { selected: true } } },
    { googleCustomers: { some: { selected: true } } },
  ],
} satisfies Prisma.AdConnectionWhereInput;

/**
 * Make `ids` the selected accounts of a connection. Rows must already exist (providers upsert the
 * account first); ids without a row are ignored, so selection can never point at nothing.
 */
export async function setSelectedAccounts(
  db: Db,
  provider: AdvertisingProvider,
  adConnectionId: string,
  ids: readonly string[],
) {
  const list = [...ids];
  switch (provider) {
    case 'META':
      await db.metaAdAccount.updateMany({ where: { adConnectionId }, data: { selected: false } });
      if (list.length > 0) {
        await db.metaAdAccount.updateMany({ where: { adConnectionId, metaAccountId: { in: list } }, data: { selected: true } });
      }
      return;
    case 'TIKTOK':
      await db.tikTokAdvertiser.updateMany({ where: { adConnectionId }, data: { selected: false } });
      if (list.length > 0) {
        await db.tikTokAdvertiser.updateMany({ where: { adConnectionId, advertiserId: { in: list } }, data: { selected: true } });
      }
      return;
    case 'GOOGLE_ADS':
      await db.googleAdsCustomer.updateMany({ where: { adConnectionId }, data: { selected: false } });
      if (list.length > 0) {
        await db.googleAdsCustomer.updateMany({ where: { adConnectionId, customerId: { in: list } }, data: { selected: true } });
      }
      return;
  }
}

export async function setSelectedCatalogs(
  db: Db,
  provider: AdvertisingProvider,
  adConnectionId: string,
  ids: readonly string[],
) {
  const list = [...ids];
  if (provider === 'META') {
    await db.metaProductCatalog.updateMany({ where: { adConnectionId }, data: { selected: false } });
    if (list.length > 0) {
      await db.metaProductCatalog.updateMany({ where: { adConnectionId, metaCatalogId: { in: list } }, data: { selected: true } });
    }
  } else if (provider === 'TIKTOK') {
    await db.tikTokCatalog.updateMany({ where: { adConnectionId }, data: { selected: false } });
    if (list.length > 0) {
      await db.tikTokCatalog.updateMany({ where: { adConnectionId, tiktokCatalogId: { in: list } }, data: { selected: true } });
    }
  }
}

/** Deselect everything on a connection (reconnect with a new identity, disconnect). */
export async function clearSelection(db: Db, provider: AdvertisingProvider, adConnectionId: string) {
  await setSelectedAccounts(db, provider, adConnectionId, []);
  await setSelectedCatalogs(db, provider, adConnectionId, []);
}
