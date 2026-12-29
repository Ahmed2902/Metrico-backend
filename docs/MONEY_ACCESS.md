# Who may see money

Product rule (2026-12-07): **a Viewer sees nothing money-related.** Revenue, profit, costs, margins, fees, ad spend, return on
ad spend, valuation, refunds and discounts need the `viewMoney` capability (Owner, Admin, Analyst). See
[ROLES_AND_CAPABILITIES.md](ROLES_AND_CAPABILITIES.md). Counts, statuses and names stay visible.

## How it is enforced

Two layers, so a new field cannot leak by being forgotten.

1. **Refused outright.** These are money by nature and answer a Viewer `403 FORBIDDEN` before any data is read:
   `business-performance`, `ads`, `creatives`, `geo`, `advertising/reconciliation`, `costs`, `inventory/valuation`.
2. **Scrubbed on the way out.** `restrictMoneyResponse` (mounted once for `/v1/stores/:storeId/*`) rewrites every JSON answer for
   a role without `viewMoney`:
   - any field whose name says money (`revenue`, `profit`, `cost*`, `spend`, `roas`, `fee*`, `price`, `amount`, `refund*`,
     `discount*`, `tax`, `valuation`, `budget`, `shipping`, `cod`, `impact` and the like) becomes `null`. Never 0, never an
     error, so the product shows its usual "not available";
   - an evidence row or series that names money (`{ key: "roas", value: 2.1 }`) or carries a currency unit loses its value;
   - findings about money are left out of lists; a report loses its `money`, `commerce` and `profitAndLoss` sections and every sheet (`docs/REPORTS.md`);
   - the response carries `X-Metrico-Money-Restricted: 1`.
   Hiding too much is the safe error: `costCoverage` and `refundedUnits` are hidden too.

**AI clients follow the same rule.** For a Viewer the tools `metrico_get_money_summary`, `metrico_get_cost_breakdown`,
`metrico_get_cost_coverage`, `metrico_get_ads`, `metrico_get_top_creatives` and `metrico_get_creative_analysis` answer "your
role cannot read money figures"; the other tools and resources are scrubbed; `metrico://store/snapshot` is refused; a
finding about money is refused.

**Advisor.** For a Viewer the feed, its `total`, the detail and status changes leave out findings in the Money and Ads areas and
any rule about refunds, discounts, margin, cost, fees, spend, ROAS or LTV.

## Known limit

The scrub reads field names, not sentences. Prose that says a figure in words (a finding's title, a note) is not rewritten,
which is why money findings are dropped rather than edited. A new money field with an unrecognisable name would be shown to a
Viewer; the list of money words is `MONEY_WORD` in `src/modules/stores/money-access.ts`.

## Adding a store route

`tests/modules/stores/money-access.test.ts` lists every router mounted under `/v1/stores/:storeId`. A new one fails the test until
someone classes it as refused (add `requireCapability('viewMoney')`) or scrubbed.
