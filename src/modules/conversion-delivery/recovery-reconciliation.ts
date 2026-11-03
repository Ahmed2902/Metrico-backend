import { z } from 'zod';
import { requireRecoveryPreview } from './recovery-preview.js';
import { purchaseEligibility, readPurchaseFacts } from './purchase-policy.js';
import { readRecoveryCohort, RECOVERY_COHORT_LIMIT } from './recovery-reconciliation.repository.js';

const DAY = 86400_000;
const querySchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export async function recoveryReconciliation(storeId: string, query: unknown, now = new Date()) {
  requireRecoveryPreview(storeId);
  const input = querySchema.parse(query);
  const to = input.to ? new Date(input.to) : now;
  const from = input.from ? new Date(input.from) : new Date(+to - DAY);
  z.object({ from: z.date(), to: z.date() })
    .refine(
      (v) =>
        +v.from < +v.to &&
        +v.to <= +now &&
        +v.to - +v.from <= 7 * DAY &&
        +v.from >= +now - 30 * DAY,
      'Choose a past interval of at most 7 days within the last 30 days',
    )
    .parse({ from, to });
  const data = await readRecoveryCohort(storeId, from, to);
  const exclusions: Record<string, number> = {};
  let commerceRulesEligible = 0;
  for (const order of data.orders) {
    // Evidence is reported separately: this is not permission or send eligibility.
    const reason = purchaseEligibility({
      ...order,
      checkoutLinked: true,
      installedAt: data.connection!.installedAt,
      facts: readPurchaseFacts(order.purchaseFacts),
    });
    if (reason) exclusions[reason] = (exclusions[reason] ?? 0) + 1;
    else commerceRulesEligible++;
  }
  return {
    asOf: now.toISOString(),
    interval: { from: from.toISOString(), toExclusive: to.toISOString() },
    connected: data.connection?.status === 'ACTIVE',
    cohort: {
      importedOrders: data.orders.length,
      commerceRulesEligible,
      commerceExclusions: exclusions,
      recordedCartLinks: data.orders.filter((o) => o.recoveryEventId).length,
      recordedCheckoutLinks: data.orders.filter((o) => o.checkoutTokenHash).length,
      limit: RECOVERY_COHORT_LIMIT,
      truncated: data.truncated,
      selection: 'MOST_RECENT_SHOPIFY_CREATED_AT_IN_CURRENT_INSTALLATION',
    },
    channels: (['META', 'TIKTOK', 'GOOGLE_ADS'] as const).map((provider) => {
      const d = data.deliveries.find((row) => row.provider === provider);
      const reasons: Record<string, number> = {};
      for (const row of data.reasons.filter((row) => row.provider === provider)) {
        // Persisted reason codes are internal enums. Never echo unexpected text.
        const key =
          row.reasonCode && /^[A-Z][A-Z0-9_]{0,63}$/.test(row.reasonCode)
            ? row.reasonCode
            : 'OTHER';
        reasons[key] = (reasons[key] ?? 0) + row._count._all;
      }
      return {
        provider,
        ordersWithQueueRecord: d?.queuedOrders ?? 0,
        ordersWithoutQueueRecord: data.orders.length - (d?.queuedOrders ?? 0),
        ordersWithAcceptedRequest: d?.acceptedOrders ?? 0,
        deliveryRecords: {
          total: d?.records ?? 0,
          pending: d?.pending ?? 0,
          processing: d?.processing ?? 0,
          retrying: d?.retrying ?? 0,
          accepted: d?.accepted ?? 0,
          terminal: d?.terminal ?? 0,
          skipped: d?.skipped ?? 0,
          shadow: d?.shadow ?? 0,
        },
        reasons,
        acceptanceDelay: {
          measuredRecords: d?.measuredAcceptances ?? 0,
          averageSeconds: d?.averageAcceptanceDelaySeconds ?? null,
        },
        matchingFieldCoverage: {
          denominatorPreparedRecords: d?.coveragePrepared ?? 0,
          clickId: d?.clickId ?? 0,
          browserId: d?.browserId ?? 0,
          email: d?.email ?? 0,
          phone: d?.phone ?? 0,
          externalId: d?.externalId ?? 0,
          ip: d?.ip ?? 0,
          userAgent: d?.userAgent ?? 0,
        },
        platformMatch: 'NOT_VERIFIED',
        attribution: 'NOT_VERIFIED',
      };
    }),
    interpretation:
      'One fixed cohort of non-test Shopify orders, current installation only. Queue counts include all destinations, including disabled ones; multiple destinations can produce multiple records per order. Commerce rules and recorded links do not establish consent or paid-touch eligibility. Missing queue records are unexplained, not proven tracking loss. Acceptance means API acknowledgement, not customer matching or attribution. Truncated cohorts are samples, not whole-store totals.',
  };
}
