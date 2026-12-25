# Returned items count as back in stock unless marked as lost

Contract v1.0 (AHM-328), accepted on 25 December 2026. Ahmed approved the setting the same day.

## Why
Without a courier, one returned order that nobody checked makes "Return loss" and net profit Unknown for its month. A merchant whose returned goods normally go back on the shelf can say so once.

## What it does
A store setting, off by default. On: a returned order that nobody checked counts as `RECOVERABLE`, so its return loss is a known 0.

- Applied when reading. It never writes an inspection, so switching it off brings Unknown back exactly.
- An answer for the order (Back in stock or Lost) or a recorded cost always wins.
- It covers unchecked returns of every month, past ones included. The screen says so before it is switched on.
- **Product cost does not change.** Cost comes off only for units Shopify confirms as restocked (REV-14). The setting's text must not promise that product cost comes back.
- It says nothing about stock quantities and never changes them.
- Saved and sent reports never change.

## A connected courier
A courier can report that the parcel came back without saying what it charged. Today that order is Unknown. The setting would turn an unknown courier fee into 0.

The setting does not apply to an order with a courier return parcel whose fee is not known. It stays Unknown with reason `COURIER_FEE_NOT_KNOWN`. The setting is a statement about the goods, not about what the courier took. Once the fee arrives it is recorded as a cost and the order is known. The merchant can still answer for the order by hand, as today, and that answer makes it known.

## One place
`ReturnsService` decides the condition of an order. Money, cost per delivered order, break-even, what-if, the overview, exports, reports and the connected AI all take the return loss from there. Stored profit rows hold revenue and product cost only, never return loss, so nothing is rebuilt; cached answers of the store are dropped on a switch.

## API
| Method and path | Who | |
| --- | --- | --- |
| `GET /costs/returns/setting` | may see money | `{ backInStockUnlessLost, updatedAt }` |
| `PUT /costs/returns/setting` | may edit costs | `{ backInStockUnlessLost: boolean }`. Audit log: "Changed a return inspection or return cost" gets its own summary |
| `GET /costs/returns/open` | may see money | as today, and each order gets `state` |

With the setting off the list keeps today's fields and meaning: `total` is the number of orders that need an answer. With it on, `total` also counts `BY_SETTING` orders, so a page reads `counts.unknown` for "need an answer", and the unknown ones come first.

`COURIER_FEE_NOT_KNOWN` also covers a parcel still on its way back and a fee not yet recorded: the fee is not settled. Bosta does not send this fee today, so with Bosta connected such orders stay Unknown until answered by hand.

`state` is `NOT_CHECKED`, `COURIER_FEE_NOT_KNOWN` or `BY_SETTING`. With the setting on, orders that count by it stay in the list, so they can still be marked as lost. The answer gets `counts: { unknown, bySetting }`; Money is Unknown because of returns exactly when `unknown` is above 0.

Money's return line gets the note "N returned orders count as back in stock by your setting", and `dataQuality` gets `{ code: 'RETURNS_BY_SETTING', severity: 'INFO', count }`. They are never shown as checked. The P&L uses the same code.

## Storage
`ReturnSetting`: one row per store with the value, who changed it and when. RLS on, no anon or authenticated grants, removed with the store's data.

## Tests
- Setting off: every answer is what it was.
- On and off: Money, cost per delivered order, break-even and the list agree on which orders are Unknown.
- An inspection, a cost and a courier return without a fee each win over the setting.
- Net profit with the setting on changes by the return loss only; product cost stays the same.
