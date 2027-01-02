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

Source: Bosta's "Get Shipment Status via Webhook" page (read 2026-12-05). The webhook is the only Bosta
payload whose fields are documented in prose; the API reference pages are rendered in the browser and
were not readable from here, so read-endpoint field names are **Not confirmed**.

| Generic column | Bosta field | Status |
| --- | --- | --- |
| `providerShipmentId` | `_id` (string) | Docs-only |
| `trackingNumber` | `trackingNumber` (the example shows a number; store as text) | Docs-only |
| `merchantReference` | `businessReference` (string, sent at creation) | Docs-only |
| `rawType` | `type`: `SEND`, `EXCHANGE`, `CUSTOMER_RETURN_PICKUP`, `RTO`, `SIGN_AND_RETURN`, `FXF_SEND` | Docs-only |
| `rawState` | `state` (number) | Docs-only |
| `statusOccurredAt`, event `occurredAt` | `timeStamp` (number, milliseconds) | Docs-only |
| `codAmount` | `cod` (number, "only in Delivered state") | Docs-only |
| delivery proof | `isConfirmedDelivery` (boolean, "sent as a proof of delivery") | Docs-only; kept in `raw` |
| promise date | `deliveryPromiseDate` (`DD-MM-YYYY`) | Docs-only; kept in `raw` |
| exception | `exceptionCode` (number) and `exceptionReason` (string), "only in Exception state" | Docs-only; in event `evidence` |
| attempts | `numberOfAttempts` (number) | Docs-only; kept in `raw` |
| fee columns, `feeDetails` | pricing of the shipment read | Not confirmed; not in the webhook |
| `destinationCity`, `destinationZone` | drop-off city and zone | Not confirmed; not in the webhook |
| `providerCreatedAt`, `providerUpdatedAt` | shipment read timestamps | Not confirmed |

The webhook is sent after every state change and "not on order creation". It carries no event id, so the
event key is `(shipment, timeStamp, type, state)`.

## Status mapping

A state code needs the shipment type: Bosta's own table lists code 41 twice and code 45 and 46 for
different types. The mapping key is the pair (`rawType`, `rawState`). Bosta lists these states:

| Code | Bosta state name | Applies to | Metrico `status` |
| --- | --- | --- | --- |
| 10 | Pickup requested | all except Cash Collection | `CREATED` |
| 11 | Waiting for route | Cash Collection | `CREATED` |
| 20 | Route assigned | all types | `CREATED` |
| 22 | Picking up from consignee | CRP, Exchange | `IN_TRANSIT` |
| 40 | Picking up | Cash Collection | `IN_TRANSIT` |
| 21 | Picked up from business | Send, Exchange | `IN_TRANSIT` |
| 23 | Picked up from consignee | CRP, Exchange | `RETURN_IN_PROGRESS` |
| 41 | Picked up, heading to customer | Send, Fulfillment Send | `OUT_FOR_DELIVERY` |
| 41 | Picked up, heading to you | Exchange, CRP, RTO | `RETURN_IN_PROGRESS` |
| 24 | Received at warehouse | all except Cash Collection | `IN_TRANSIT` |
| 25 | Fulfilled | Fulfillment | `UNKNOWN` until AHM-209 |
| 30 | In transit between hubs | all except Cash Collection | `IN_TRANSIT` |
| 45 | Delivered | Send, Fulfillment Send, Cash Collection | `DELIVERED` |
| 46 | Returned to business | Exchange, CRP, RTO | `RETURNED` |
| 47 | Exception | all types | `EXCEPTION` (delivery attempt failed when the NDR code says so; AHM-209 decides) |
| 49 | Canceled | all types | `CANCELLED` |
| 48 | Terminated | all types | `CANCELLED` |
| 100 | Lost | all types | `EXCEPTION` |
| 101 | Damaged | all except Cash Collection | `EXCEPTION` |
| 60 | Returned to stock | Fulfillment | `UNKNOWN` until AHM-209 |
| 102 | Investigation | all | `EXCEPTION` |
| 103 | Awaiting your action | Exchange, CRP, RTO | `RETURN_IN_PROGRESS` |
| 104 | Archived | all except Cash Collection | `UNKNOWN` (keep the last status) |
| 105 | On hold | all except Cash Collection | `EXCEPTION` |

These rows are the mapping the code uses (`bosta.status.ts`). A test reads this table and checks the code gives
the same status for every row and every webhook type it applies to, so the two cannot drift. Ingestion stores `rawType` and `rawState` and sets `status` to `UNKNOWN` for every pair it does not
map. A pair that is not in this table is always `UNKNOWN`. Return-side exception codes (20 to 30) mean
Bosta could not hand the parcel back to the merchant; they do not reverse a delivery.

## Not in this change

- The Bosta client, connection screen and webhook receiver (AHM-206, 08.4).
- History import and incremental sync (AHM-207, 08.5). `SyncRun` and `WebhookDelivery` get their courier
  link there; they reference `AdConnection` today.
- Matching rules (AHM-208, 08.6) and lifecycle mapping (AHM-209, 08.7). The tables only store the results.


## Ingestion

The Bosta webhook receiver, connection endpoints and the status mapping in code (`src/modules/bosta/bosta.status.ts`) are described in [BOSTA_CONNECTION.md](BOSTA_CONNECTION.md). The mapping there is the proposal in this contract; AHM-209 owns the final lifecycle.

## Matching and manual linking (AHM-208)

Code: `src/modules/shipments`. Rules (SHP-02..SHP-06). Ahmed widened SHP-02 and the matching rule of AHM-208 on 2027-01-02: the tracking number
is a second exact identifier, and other details may *suggest* an order, flagged, for a person to confirm.

**1. Exact match, linked automatically** (`shipment-matching.ts`)

- The courier's merchant reference (Bosta `businessReference`) equals the order name (`#1042`), the name without `#`, or the numeric Shopify order id, after trimming whitespace and one leading `#`. The Bosta Shopify app puts the shop's handle in front (`my-shop:#1042`); it is removed only when it is exactly this store's `myshopify.com` handle.
- Or the courier's tracking number equals a tracking number on one of the order's live Shopify fulfilments (`OrderTracking`; spaces, `#`, case and Arabic digits aside). Rollout key `tracking-number-match`, on for every store.
- Only when exactly one order **and** exactly one live shipment carry the identifier. Several stay unmatched for a person (SHP-04). A tracking number settles a reference that two parcels or two orders share.
- The two identifiers point to different orders: `CONFLICT`, nothing is linked.
- The parcel was made more than 2 days before the order was placed: `PARCEL_OLDER_THAN_ORDER`, nothing is linked. Order names repeat when a shop starts again or a second shop uses the same courier account.
- A shipment a person has linked or unlinked is never touched by automation again.
- Runs when a shipment changes, when an order is saved (its parcel or tracking number may have come first), and daily for waiting shipments.

Tracking numbers are read with every order (`Order.fulfillments`, covered by `read_orders`) and in the full history. Each Shopify sync also reads them for stores with waiting parcels: the whole time those parcels cover while some order was never read, then the last 30 days.

**2. Suggested order, never linked by itself** (`shipment-suggestion.ts`)

- For delivery parcels no exact match could link. The dates must fit (order up to 14 days before the parcel), nothing known may contradict it (another cash amount, another governorate), and the cash to collect or an order number written on the parcel must agree.
- `LIKELY`: the cash **and** the governorate agree, or the order number is written on the parcel, and no other order and no other waiting parcel fits as well. Everything else is `POSSIBLE`. At most three are shown, each with its reasons.
- Until a person confirms it, a suggestion changes nothing: the order stays Pending and the parcel's fee and outcome count toward no order. A confirmed one is a link by hand with the reasons kept as evidence.
- "Not this order" adds a `REJECTED` history row: that order is not offered, or matched automatically, for the shipment again.
- Receiver name, phone and street are not stored and not used. From a parcel's description and note only order numbers are kept (`CourierShipment.orderMentions`), never the text.

Evidence: the `my-shop:#1042` form is third-party (two unrelated public integrations), and item count, description and notes are documented by Bosta for a new parcel; none of them is seen on an account of ours yet. On the first real account (2027-01-02) both parcels, from 2023, had **no** reference, so they wait for a manual link.

API under `/v1/stores/:storeId/shipments`: `GET /unmatched` (why each waits, and `suggestions`), `GET /:id/links` (history), `POST /:id/link {orderId, reason}`, `POST /:id/unlink {reason}`, `POST /suggestions/confirm` and `POST /suggestions/refuse` with `{items: [{shipmentId, orderId}]}` (up to 100; each answer is `LINKED`, `REFUSED` or `CHANGED`). The writes are OWNER/ADMIN; every write appends an audit row with its actor; the latest link or unlink row is the current link, and unlinking is reversible by linking again.

## Order delivery outcome (AHM-209)

`deriveOrderOutcome` (`src/modules/shipments/order-outcome.ts`) turns an order's linked shipments into one outcome:
`NO_SHIPMENT`, `IN_PROGRESS`, `DELIVERED`, `PARTIALLY_DELIVERED`, `RETURNED`, `FAILED`, `CANCELLED` or `UNKNOWN`,
plus `customerReturn` (`NONE`, `IN_PROGRESS`, `COMPLETED`). Rules: an order is delivered only when every live delivery
shipment is delivered (SHP-07); a shipment replaced by a successor is ignored (SHP-08); a shipment the lifecycle cannot
read is never counted as delivered (SHP-10); a customer return pickup is reported separately and does not change the
delivery outcome (revenue reversal is AHM-210). `GET /v1/stores/:storeId/shipments/orders/:orderId` returns the outcome and
the shipments.

Out-of-order events: the current status follows the courier's own event time, older events only add history
(DB test `bosta-ingestion.db.test.ts`, "keeps the latest status when notifications arrive out of order").

Statuses the issue lists but the data cannot tell apart yet: **picked up** (folded into `IN_TRANSIT`),
**refused** (Bosta's exception is one state, `47`; the refusal reason is in the NDR exception code whose list is Unconfirmed,
so it stays `EXCEPTION`), **lost/damaged** (`EXCEPTION`). They are not split until a real account shows the codes (AHM-204).

## Courier-confirmed revenue (AHM-210)

With Bosta connected, `GET /v1/stores/:storeId/business-performance` reads each order's shipments and gives the revenue
rules a verified outcome (`deriveCourierRevenueEvidence`, `src/modules/shipments/courier-revenue.ts`). The same
`deriveOrderFacts` path as before decides the state, so Shopify-only stores and Shopify returns use unchanged code.

| Courier says | Revenue state | Dated by |
| --- | --- | --- |
| Every outbound shipment delivered | Delivered (labelled **Courier-confirmed**) | latest delivery date |
| Delivered, then the customer return pickup came back | Excluded (reversed) | return pickup date; the delivery stays in the event series on its own date |
| A delivered shipment later marked returned | Excluded (reversed) | return date; delivery date from the event history |
| Came back, never delivered (refused, return to sender) | Excluded | return date |
| Every shipment cancelled | Excluded | cancel date |
| Moving, partly delivered, exception, unreadable, nothing linked | stays Pending | none |

- **Exception is not final.** Bosta exceptions can be rescheduled, so they reverse nothing until a final status arrives.
- **Partly delivered is not reversed.** The courier does not say which items came back; item-level reversal needs the
  Shopify return (04.5) and is not guessed here.
- **No double counting.** A courier reversal removes the order's amount once. A Shopify refund on the same order is kept as
  evidence (`reconciliation.orders[]`: both the refund fact and the courier outcome, with the amount and reversal date)
  and is never subtracted again. A delivered order Shopify shows as fully refunded is counted in
  `reconciliation.deliveredButFullyRefunded` for review, not hidden.
- **Switch date.** `courier.switchDate` is the store-local date the live Bosta connection was created. Orders created before it
  stay Assumed until the courier reports an outcome for them (REV-02, SHP-18). Reconnecting after a disconnect starts a new
  connection and a new switch date.
- **Dates.** A confirmed delivery with no courier date counts in revenue but not on the event timeline;
  `courier.confirmedWithoutDate` says how many. The cohort series always uses the Shopify order date (REV-04).
- **After disconnecting**, stored shipments still back past outcomes; new orders are Assumed again.
- Evidence labels: the status-to-outcome rules are Implemented and tested; whether Bosta's real `45`, `46`, `48` events carry
  these dates in production is Needs real-account verification (AHM-204).

## Courier reconciliation and data quality (AHM-212)

`GET /v1/stores/:storeId/shipments/health` (any store member) compares Shopify orders with courier shipments and
returns the drift a merchant can act on. It is computed on read from existing rows; nothing is stored and no
migration is involved.

Response: `{ courierConnected, coverage, items[] }`. Without a courier connection `courierConnected` is `false` and
`items` is empty (nothing to compare, never a false alarm). Orders are only checked from the day the courier was
connected, so history before that is never reported as missing.

| Code | Severity | Meaning |
| --- | --- | --- |
| `FULFILLED_ORDER_NO_SHIPMENT` | WARNING | Fulfilled, not cancelled order with no courier shipment after 3 days |
| `SHIPMENT_NO_ORDER` | WARNING | Shipment with no linked order after 2 days (cash collections and cancelled shipments excluded) |
| `SHIPMENT_STUCK` | WARNING | Open shipment sitting in one status longer than that status allows |
| `SHIPMENT_FEE_MISSING` | INFO | Finished forward/exchange/return shipment whose fee the courier did not report |
| `COD_AMOUNT_MISMATCH` | WARNING | Delivery-leg COD differs from the order total by more than max(1, 1%), same known currency |

Each item has `count`, a short `summary`, and up to 20 `links` (`{ type: 'ORDER' | 'SHIPMENT', id, label, detail }`) so
the page can open the order or shipment; `truncated` says more exist. A missing value is never treated as zero.

Advisor findings and the daily run hook are deferred until the findings framework is in the stack (AHM-213 covers the
Advisor side); the checks are pure functions in `courier-health.ts` so a finding source can reuse them.

## Courier outcomes in Delivery and MCP (AHM-213)

With `courierMode = bosta`, `GET /v1/stores/:storeId/delivery/overview` fills the courier metrics and adds
`courier.outcomes` (the same object `metrico_get_delivery` returns). Without a courier the metrics stay
`NEEDS_COURIER` and `outcomes` is `null`.

- One source of truth: the order outcome and verified outcome come from `deriveOrderOutcome` and
  `deriveCourierRevenueEvidence`, the same functions Money uses, so the numbers agree for the same store.
- `funnel`: orders by outcome (NO_SHIPMENT, IN_PROGRESS, DELIVERED, PARTIALLY_DELIVERED, RETURNED, FAILED, CANCELLED,
  UNKNOWN). Orders from before the courier was connected are not counted as NO_SHIPMENT.
- Rates are fractions (0 to 1) of orders with a final outcome and carry `of` (how many). `deliveryRate`,
  `returnToOriginRate` (came back never delivered), `postDeliveryReturnRate` (delivered then returned by the
  customer). No final orders gives `NO_FINAL_ORDERS` and a null value, never 0. There is no refusal rate: the courier
  does not report refusals apart from other returns.
- `averageDeliveryDays`: Shopify order date to the courier's delivery date, delivered orders with both dates;
  `sample` and `withoutDates` say how many were used and how many were skipped.
- `byRegion` / `byProduct`: top 25 groups, `lowSample` when fewer than 5 final orders. Unknown region is its own group.
- Orders cancelled in Shopify are left out, except when their parcel came back: a refused order is often cancelled afterwards, and without
  it the refusal rate would be too low. Money counts the same orders (REV-16).
- `cashAtRisk`: cash on delivery on live, undelivered outbound shipments per currency, with counts of shipments
  that had no amount or no currency (they are not added in as 0). A refused parcel on its way back brings no cash and is not in it, also
  when the way back is a parcel of its own (`comingBack`).
- The cash of a parcel (`parcelCash`, one rule for every screen) is the amount the courier gave. Without one it is a known 0 when the order
  is paid by bank transfer, or Shopify says it is paid and no payment method is cash on delivery; a return the customer asked for is 0 too.
  Anything else is Unknown, never 0.
- `unmatchedShipments`: live shipments in the range with no linked order.

Money, Customers and Ads regions pick up the courier lines through the same outcome functions (Money already does);
the Advisor findings (refusal spike, ads into high-return regions, slow areas, COD cash at risk) wait for the findings
framework to be in the stack.
