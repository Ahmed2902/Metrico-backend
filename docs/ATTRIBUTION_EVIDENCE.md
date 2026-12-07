# Order attribution evidence (AHM-193)

For every order that has a linked storefront session, Metrico keeps the evidence for why the order was attributed the
way it was. It is first-party only: what the Metrico Pixel saw. Ad platforms report their own conversions per ad;
those numbers are separate and are never merged into this evidence.

## Read it

`GET /v1/stores/:storeId/pixel/orders/:orderId/attribution` (Pro plan, same as visitor journeys, because it lists a
visitor's touches across sessions).

```json
{
  "orderId": "…",
  "source": "METRICO_FIRST_PARTY",
  "state": "RECORDED",
  "current": { "version": 2, "reason": "LATE_TOUCH", "state": "ATTRIBUTED", "channel": "PAID_SEARCH",
               "provider": "GOOGLE", "paid": true, "model": "LAST_NON_DIRECT", "lookbackDays": 7,
               "winningIndex": 1, "touches": [ … ], "supersededAt": null },
  "versions": [ { "version": 2, … }, { "version": 1, "supersededAt": "…", … } ],
  "providerReported": { "included": false, "note": "…" }
}
```

`state: NOT_RECORDED` means no evidence exists yet (the order has no linked session). Show it as "not recorded",
never as "direct".

## The model

`LAST_NON_DIRECT`, version 1, lookback 7 days. Of the visitor's touches in the 7 days before the order, the latest one
that is not direct or unknown wins.

| `state` | Meaning |
| --- | --- |
| `ATTRIBUTED` | A non-direct touch won. `channel`, `provider`, `paid` and `basis` come from it. |
| `DIRECT_ONLY` | Every touch in the window was direct. |
| `NO_TOUCHES` | The pixel saw nothing for this visitor in the window. Not a guess. |

Touches come from the order's linked sessions and from the same visitor's other sessions. A touch up to 10 minutes
after the order is stamped still counts (checkout finishing); later ones do not.

## Versions and late touches

Rows are append-only. When a delayed event arrives, the session is rebuilt and the visitor's affected orders are
recomputed. If the evidence changed (its hash differs) a new version is written and the previous one is marked
`supersededAt`; its result is kept as it was. If nothing changed, nothing is written.

| `reason` | Meaning |
| --- | --- |
| `INITIAL` | First evidence for the order. |
| `LATE_TOUCH` | The new evidence has a touch the previous version did not. |
| `CHANGED_INPUT` | Anything else, for example a touch that no longer exists. |

Recomputation runs when a session is rebuilt and when a pending order link is resolved. A failure there never fails
the session rebuild.

## Consent boundary (click IDs)

Click IDs (`fbclid`, `gclid`, `gbraid`, `wbraid`, `ttclid`) and the ad identifiers that come with them are stored on a
pixel event only when all three hold: consent is `GRANTED` or `NOT_REQUIRED`, the shopper allowed ad sharing, and the
store has an ad connection that permits capture. Otherwise they are dropped at ingest and only the UTMs are kept. With
consent `DENIED` or `UNKNOWN` the event is not stored at all. `tests/modules/pixel/pixel-consent-boundary.test.ts`
pins each case.

The evidence never holds click IDs either: each touch records only which kinds were present (`META`, `GOOGLE`,
`TIKTOK`), plus the campaign, ad group and ad identifiers.

When a shopper withdraws ad sharing later, existing events keep their first-party click IDs but stop being shared
(`adSharingAllowed` false, browser match data cleared). That is the behaviour before this change and it is unchanged.

## Privacy purge

`OrderAttributionEvidence` cascades with the order and the store, and `shop/redact` deletes it explicitly before the
orders.
