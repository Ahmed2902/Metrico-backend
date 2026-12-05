# Advertising connections

Every advertising channel (Meta, TikTok, Google Ads) is one row in `AdConnection`, keyed by
`(storeId, provider)`. The channel-specific tables that used to hold the same columns
(`MetaConnection`, `TikTokConnection`, `GoogleAdsConnection`) are gone.

## What lives where

| In `AdConnection` (shared by every channel) | In provider tables (differs per channel) |
| --- | --- |
| `provider`, `status`, `scopes`, `apiVersion` | Meta: `MetaAdAccount`, `MetaProductCatalog`, campaigns, ads, insights |
| `accessTokenCiphertext`, `accessTokenExpiresAt`, `refreshTokenCiphertext`, `refreshTokenExpiresAt` | TikTok: `TikTokAdvertiser`, `TikTokCatalog`, campaigns, ads, insights |
| `externalUserId`, `externalBusinessId` (Meta user and business, TikTok open id and business center) | Google Ads: `GoogleAdsCustomer`, `GoogleAdsSyncCheckpoint` |
| | `selected` flag on each account / catalog row (see Selection) |
| `lastSyncedAt`, `lastSyncStatus`, `lastSyncError`, `settings` (JSON for anything without a column) | |

Provider tables reference the row through `adConnectionId`. `SyncRun` and `WebhookDelivery` use the
same single `adConnectionId` instead of one nullable column per provider.

## Selection

Which accounts and catalogs a merchant picked is a `selected` boolean on each account and catalog row
(`MetaAdAccount`, `MetaProductCatalog`, `TikTokAdvertiser`, `TikTokCatalog`, `GoogleAdsCustomer`),
not a list of ids on the connection. A selection therefore always points at a row that exists, and it
can be joined and indexed like any other column. `src/modules/ad-connections/ad-selection.ts` is the
only place that knows which table holds which channel's rows:

- `setSelectedAccounts` / `setSelectedCatalogs` replace the selection as a whole; ids with no row are
  ignored, so providers upsert the account first, then select.
- `clearSelection` deselects everything (reconnect with a new identity, disconnect). The rows stay, so
  history is kept.
- `selectedAccountsSelect[provider]` is the Prisma `select` fragment that loads the selected ids, and
  `selectedAccountIdsOf(row)` reads them back. `hasSelectedAccount` is the relation filter for "this
  connection has at least one selected account".

`scopes` stays a `text[]` column: it is the set of OAuth scopes the provider granted, always read and
written as a whole and never queried by a single scope.

## Reading and writing

`src/modules/ad-connections/ad-connection.ts` holds the shared pieces: `AD_PROVIDERS`,
`adConnectionKey(storeId, provider)` for `findUnique` / `upsert`, `connectionFor(store, provider)` to
pick one channel out of `store.adConnections`, and `isConnectedStatus`.

Each provider repository still exposes its own vocabulary to its service (`metaUserId`,
`selectedAdvertiserIds`, `selectedCustomerIds`) through a small mapper, so provider services and the
public API responses did not change. Code that works across channels (billing, sync health,
reconciliation, unified advertising, disconnect, privacy purge) reads the generic fields and loops
over `AD_PROVIDERS`; none of it branches per channel any more.

The store summary API still returns `metaConnection`, `tiktokConnection` and `googleAdsConnection`
next to the new `adConnections` list, so the frontend can move to the list without a coordinated
deploy.

## Adding a channel

1. Add the value to the `AdvertisingProvider` enum (and `BillingAdProvider` if it is billable) and add
   it to `AD_PROVIDERS`.
2. Create the provider module (OAuth, API client, repository). Upsert its connection with
   `adConnectionKey(storeId, '<PROVIDER>')`; put identity in `externalUserId` / `externalBusinessId`,
   anything else in `settings`. Selection is the `selected` flag on the provider's account and
   catalog rows, written with `setSelectedAccounts`.
3. Put any provider-specific entities in their own tables with an `adConnectionId` foreign key.
4. Register it in the unified advertising and reconciliation providers. Billing, sync health,
   disconnect and the privacy purge pick it up from the shared table.

`SyncRun.provider` still uses the `IntegrationProvider` enum (Shopify, Meta, TikTok). Add the new
value there if the channel records sync runs.

## Couriers

Couriers (Bosta first) authenticate with API credentials rather than OAuth and sync shipments, not ad
spend, so they get their own `CourierConnection` with the same shape of solution: one table keyed by
`(storeId, provider)`, shared credential and status columns, a `settings` JSON column, and
provider-specific child tables. The tables exist (`CourierConnection`, `CourierShipment`,
`CourierShipmentEvent`, `CourierShipmentOrderLink`); see `docs/COURIER_DATA_CONTRACT.md`. The Bosta connection and webhook receiver are in
`docs/BOSTA_CONNECTION.md`.

## Migration

`20261205000000_ad_connection_single_table` copies every existing row into `AdConnection` with its
original id, renames each child table's connection column in place, folds `SyncRun` and
`WebhookDelivery` into `adConnectionId`, and drops the three old tables. Apply it with
`prisma migrate deploy` together with the code that reads the new table; the previous release cannot
read the new schema.
