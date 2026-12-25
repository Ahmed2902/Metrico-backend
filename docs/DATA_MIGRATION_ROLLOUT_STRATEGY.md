# Cross-domain data migration and rollout strategy (AHM-10)

Scope: Phase 1 additions (FX, usage budget, feature flags, refund transactions, business
performance, sync health). Owner decision: migrations are applied by the owner, never by
automation; this document describes the order and the gates.

## Principles

- Additive first. New tables and nullable columns ship before any code reads them.
- Dual-write, then compare, then cut over reads, then retire old data. Each step is its own PR.
- Missing data stays Unknown, never zero. A backfill that cannot compute a value leaves it null.
- Every read cutover is behind a store-scoped flag (`StoreFeatureFlag`, fail-closed). Unknown or
  unset means the legacy path.
- Rollback is a flag flip while old data and the old read path still exist.

## Rollout keys (PR #223)

| Key                      | Guards                                            |
| ------------------------ | ------------------------------------------------- |
| `inventory-read`         | Canonical inventory reads                         |
| `frontend-read-path`     | UI cutover (Phase 5)                              |
| `order-discount-net`     | Line value after all discounts ([ORDER_DISCOUNTS.md](ORDER_DISCOUNTS.md)). Rebuilds the store's stored profit when switched |

Changes are audited in `StoreFeatureFlagAudit`. `canonical-finance-read` was removed on 2026-12-05; Business Performance and refund-transaction reads are always on.

## Order of application

1. `20261202180000_fx_budget_feature_flags` (FxRate, UsageBudgetEntry, StoreFeatureFlag, audit).
   Additive. Safe before any code ships; workers tolerate empty tables.
2. `20261202190000_refund_transactions` (RefundTransaction). Additive. Order sync starts writing
   transactions after deploy; existing refunds without transactions stay Unknown.
3. Deploy code with all flags unset (legacy behavior).
4. Backfill refund transactions per store through the normal reconciliation path (budgeted by the
   shared usage ledger; pauses on cap, resumes next store-local day).
5. Compare canonical reads to legacy per store using the parity tests, then enable the flag for
   one store, then all stores.

## Gates before enabling a flag for a store

- Sync health (`/sync-health`) shows no STALE or FAILED sources for the store.
- Usage budget not paused (no provider over 100 MB/day or 25 MB/integration).
- Parity test for the domain passes (entity identity, date windows, currency, timezone).
- Rollback verified: flag off restores the legacy response.

## Retirement

Legacy native tables are removed only after a full rollback window with the flag on for all
stores. That removal is outside Phase 1.

## Not covered

Courier (Phase 2), UI (Phase 5). Supabase usage stays Unknown until official telemetry exists.
