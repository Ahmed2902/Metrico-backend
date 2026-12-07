# Delivery regions (AHM-192, 04.0)

One hierarchy (country, then governorate or state, then city) so Ads, Money (shipping rules), Delivery and Customers
group by the same regions. Egypt's 27 governorates are built in; other countries get the country only.

## What is built

- `src/modules/regions/region-normaliser.ts`: `normaliseRegion({ countryCode, province, provinceCode, city })` returns a
  stable key (`EG-C` for Cairo), the English and Arabic names, a status (`MATCHED`, `COUNTRY_ONLY`, `UNKNOWN`) and how it
  matched (`PROVINCE_CODE`, `PROVINCE_NAME`, `CITY`, `NONE`). It folds case, Arabic diacritics, hamza forms, ya, ta marbuta,
  articles (`al`, `el`, `ال`) and words like "governorate" or "محافظة". The spelling table is
  `egypt-governorates.ts`; a test covers all 27 governorates and fails the build if two governorates share a spelling.
- **Never guessed.** No match is "Unknown region". A province code on its own means nothing without the country (`C` is
  Cairo only for `EG`, or when written `EG-C`). A well-known city (New Cairo, 6th of October, Mansoura and a few more that name
  exactly one governorate) is used only when the province gave nothing, and is labelled `CITY`; ambiguous cities are left out.
  Other countries never get an Egyptian governorate, whatever the province text says.
- `OrderRegion` table (migration `20261211000000_order_region`, written, not applied): the normalised region plus the raw
  province, province code and city for audit. It holds region-level text only. It is removed with its order (cascade) and with
  the store.
- `GET /v1/stores/:storeId/regions/hierarchy` (the hierarchy, names only) and `GET /v1/stores/:storeId/regions/summary`
  (orders per region for a period, names and counts only, plus how many have no synced region).

## Getting the region from Shopify (opt-in)

The order sync does not read the shipping address today, and Shopify requires protected customer data approval for address
fields. Set `SHOPIFY_ORDER_REGION_SYNC=true` only after that approval. The sync then adds
`shippingAddress { countryCode province provinceCode city }` to the order queries and nothing else (no street, name, phone,
zip). The parsed order keeps only those four keys and the address is not stored in `Order.rawJson`. If Shopify denies the
field for a shop, the detail sync retries without it (as it already does for `purchasingEntity`). The bulk history query
has no such retry: turn the flag on only when approval is in place.

Orders synced before the flag was on have no region row. The summary counts them as "Unknown region" and reports them in
`notSynced`, so the gap shows instead of looking like a small region. Re-syncing an order fills it in.

## Not built here

- Ad-platform region breakdowns mapping into this hierarchy: no region breakdown is ingested yet (06.5). They can call
  `normaliseRegion` with their province text.
- Bosta destination city and zone mapping: Bosta addresses map the same way once project 08 history import exists. The
  shipment table already holds `destinationCity` and `destinationZone`.
- Real-store verification of Shopify's province names for Egypt (needs an approved store): Needs real-account verification.
