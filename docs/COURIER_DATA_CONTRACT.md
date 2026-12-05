# Courier and shipment data contract (AHM-205, 08.3)

Every Bosta fact below comes from Bosta's public documentation (AHM-121). Nothing has been run against a
real or staging account yet, so each Bosta field is marked **Docs-only** until AHM-204 (08.2) confirms it.
The generic tables do not depend on that: they hold no Bosta column.

## Tables

| Table | One row is | Written how |
| --- | --- | --- |
| `CourierConnection` | a store's connection to one courier, unique on `(storeId, provider)` | upsert |
| `CourierShipment` | one shipment, unique on `(storeId, provider, providerShipmentId)` | upsert; holds the current status and the current order link |
| `CourierShipmentEvent` | one status change of a shipment | insert only |
| `CourierShipmentOrderLink` | one link, unlink or correction between a shipment and an order | insert only |

`CourierProvider` has one value today (`BOSTA`). Adding Mylerz, Aramex or J&T is an enum value plus a
provider module; no table changes.

Everything is store-scoped in the database, not only in code: shipments, events and links point at their
connection, shipment and order through `(id, storeId)` foreign keys, so a row can never reference another
store's connection, shipment or order. The credential column is encrypted (`credentialCiphertext`) and is
never returned by an API. A courier connection has no refresh token or expiry; add a column only if a
courier needs one.

## Rules the tables carry

| Rule | How |
| --- | --- |
| SHP-01 provider-neutral | No Bosta column anywhere (a test reads the column names). Bosta specifics go in `raw`, `feeDetails` or `CourierConnection.settings`. |
| SHP-04, SHP-05 audited linking | Links are append-only rows with `action` (LINKED, UNLINKED), `method` (AUTO_EXACT, MANUAL), `actorUserId`, `reason`, `evidence`. A database check says LINKED names an order and UNLINKED does not, and that a MANUAL change names a person and an automatic one does not. `CourierShipment.linkedOrderId` is the current link and is updated in the same transaction as the history row. |
| SHP-06 one order, many shipments | The order is a link, not part of the shipment identity. Several shipments can link to one order. |
| SHP-08 recreated shipment | `successorShipmentId` points the old shipment at the new one. The old row is kept. A shipment cannot succeed itself. |
| SHP-09 no double counting | The shipment unique key, and a unique key on events: `(shipmentId, occurredAt, rawType, rawState)`. A replayed webhook or a re-imported page inserts nothing new. |
| SHP-10 unknown stays unknown | `status` is `UNKNOWN` unless a documented (type, state) pair maps it. `rawType`, `rawState` and `rawStatusLabel` always keep the courier's own values. |
| SHP-15 minimal history | Events are status changes, not every poll. |

### Append-only

A trigger rejects `UPDATE` on `CourierShipmentEvent` and `CourierShipmentOrderLink`, and rejects `DELETE`
unless the transaction has run `SELECT set_config('metrico.privacy_purge', 'on', true)`. Only the privacy
purge (customer and shop redaction, tenant removal) does that. The application has no update or delete
path for these tables; a correction is a new row.

### Personal data

Bosta payloads carry the receiver's name, phone number and address. None of it is stored: `raw` and
`evidence` are written after those fields are removed, and the generic columns hold only the destination
city and zone. The ingestion code (08.5) owns the stripping and has to test it. The privacy purge deletes
a store's courier rows inside the same transaction as the other tenant data.

## Bosta field mapping (Docs-only)

| Generic column | Bosta field | Status |
| --- | --- | --- |
| `providerShipmentId` | `_id` | Docs-only |
| `trackingNumber` | `trackingNumber` | Docs-only |
| `merchantReference` | `businessReference` | Docs-only |
| `rawType` | `type` (SEND, EXCHANGE, CRP, RTO, Cash Collection, Fulfillment Send) | Docs-only |
| `rawState` | `state` (number) | Docs-only |
| `statusOccurredAt`, event `occurredAt` | `timeStamp` (milliseconds) | Docs-only |
| `codAmount` | `cod` | Docs-only; meaning depends on shipment type |
| fee columns, `feeDetails` | pricing fields of the shipment read | Unclear; not in the webhook example |
| `destinationCity`, `destinationZone` | city and zone of the drop-off | Unclear |
| `providerCreatedAt`, `providerUpdatedAt` | shipment read timestamps | Unclear |
| delivery confirmation | `isConfirmedDelivery` | Docs-only; kept in `raw` |
| exception, attempts, promise date | `exception`, `attempts`, `deliveryPromiseDate` | Docs-only; kept in `raw` or event `evidence` |

## Status mapping

A state code means nothing without the shipment type, so the mapping key is the pair (`rawType`, `rawState`).
The public documentation supports only these pairs for now:

| Type | State | Meaning in Bosta's docs | `status` |
| --- | --- | --- | --- |
| SEND, Fulfillment Send, Cash Collection | 41 | out for delivery | `OUT_FOR_DELIVERY` |
| SEND, Fulfillment Send, Cash Collection | 45 | delivered | `DELIVERED` |
| EXCHANGE, CRP, RTO | 41 | return or exchange side processing | `RETURN_IN_PROGRESS` |
| EXCHANGE, CRP, RTO | 46 | returned | `RETURNED` |

Every other pair maps to `UNKNOWN` until AHM-204 confirms it and AHM-209 (08.7) adds it with a test. The
list of `ShipmentStatus` values is the part most likely to grow with AHM-209; adding an enum value is a
cheap migration.

## Not in this change

- The Bosta client, connection screen and webhook receiver (AHM-206, 08.4).
- History import and incremental sync (AHM-207, 08.5). `SyncRun` and `WebhookDelivery` get their courier
  link there; they reference `AdConnection` today.
- Matching rules (AHM-208, 08.6) and lifecycle mapping (AHM-209, 08.7). The tables only store the results.
