# Product-level paid spend and contribution (AHM-191)

Served by `GET /v1/stores/:storeId/intelligence/product-ads` and the MCP tool `stride_get_product_ads`. This page
explains what the spend numbers mean. The frontend should show them as written here.

## Mapped and unmapped spend

Every unit of selected-account ad spend lands in one of two places. They always add up to total spend.

| Bucket | Meaning |
| --- | --- |
| **Mapped** | The ad has one product behind it (an exact mapping). The spend is charged to that product. |
| **Unmapped** | Everything else. It is never spread across products. |

Unmapped is split by reason in `summary.current.reconciliation.unmapped.byReason`:

| Reason | Meaning |
| --- | --- |
| `shared` | The ad promotes several products or a collection, so no single product owns the spend. |
| `ambiguous` | The ad has mappings, but none is confident enough, or they disagree. |
| `noMapping` | The ad has no product mapping, or the spend is not reported at ad level. |

`reconciliation.reconciles` is `true` when mapped plus unmapped equals the total. If the inputs disagree (more
classified spend than the account total, for example after a late provider correction) the state is `UNKNOWN`, the
split is `null` and `reconciles` is `false`. It is never clamped into a total that only looks right. When any selected
account has no data, or an unknown currency, the total is unknown and so is the split.

The older `summary.current.unmappedSpend` keeps its meaning: total minus mapped minus shared. It equals
`ambiguous + noMapping` of the reconciliation. Use `reconciliation` for new screens.

## Mapping methods

Each product's `mapping.mappedSpendByMethod` (`current` and `comparison`) splits its mapped spend by how the ads were
mapped:

* `MANUAL`: the merchant confirmed the mapping. This wins over how it was first found.
* `CATALOG`: the mapping came from a catalog item or product set.
* `DIRECT_AD`: the ad's own creative data, text, landing page or URL names the product.

An ad with several mappings counts once, under the strongest method, so the methods add up to the product's mapped
spend.

## Contribution after ads

`contributionAfterAds` is contribution before ads minus the product's mapped spend. It is `null` when contribution
before ads is unknown, or when any of the product's mapped ads has no spend row for the period.

**Cost basis.** Contribution before ads still uses each variant's stored cost and shows a value only when every sold
unit has a cost (no guessed 80% any more). It does not yet include cost overrides, custom COGS items or COGS
reversals, so it can differ from the Money statement's cost for the same product. AHM-241 moves every product-level
profit path onto the canonical per-line costs; this page and the numbers above do not change shape when it lands.

## Findings

| Rule | Fires when |
| --- | --- |
| `unified_product_paid_demand_negative_contribution` | Contribution after exact mapped spend is negative, commerce is fresh and the mapping is confident. |
| `unified_profitable_product_low_paid_support` | Contribution before ads is positive, stock is healthy, and mapped spend is zero or at most 5% of that contribution. The evidence carries `spendShareOfContribution`. |

Both stay quiet when commerce history is incomplete or the mapping is ambiguous.
