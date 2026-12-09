import { enqueueFunnelEvents } from './modules/conversion-delivery/delivery/funnel.repository.js';
import { reportDeliveryAlerts } from './modules/conversion-delivery/routing/dispatch-control.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { cleanupExternalPayloads } from './modules/integrations/external-payload.js';
import { WorkSignals } from './lib/work-signals.js';
import { advertisingReconciliationService } from './modules/advertising/reconciliation/advertising-reconciliation.service.js';
import { authEmailDeliveryService } from './modules/auth/email/auth.email-delivery.js';
import { billingReconciliationService } from './modules/billing/billing-reconciliation.service.js';
import { conversionDeliveryService } from './modules/conversion-delivery/delivery/conversion-delivery.service.js';
import { pixelAttributionService } from './modules/pixel/attribution/pixel-attribution.service.js';
import { pixelBehaviorService } from './modules/pixel/behavior/pixel-behavior.service.js';
import { pixelJourneyService } from './modules/pixel/journey/pixel-journey.service.js';
import { pixelService } from './modules/pixel/pixel.service.js';
import { pixelRollupStateRepair } from './modules/pixel/rollup/pixel-rollup-state-repair.js';
import { runAsWebhookReconciliation } from './modules/usage-budget/usage-budget.service.js';
import { fxService } from './modules/fx/fx.service.js';
import { orderLineEconomicsService } from './modules/costs/index.js';
import { adsDecisionFindingSource, adviceTrustService } from './modules/ads/index.js';
import { adsTrendFindingSource } from './modules/analytics/index.js';
import { discountFindingSource, moneyFindingSource } from './modules/business-performance/index.js';
import { customerFindingSource } from './modules/customers/index.js';
import { deliveryHealthFindingSource, deliveryHealthService } from './modules/delivery-health/index.js';
import { storefrontFindingSource } from './modules/storefront/index.js';
import './outcome-measurers.js';
import { findingOutcomeService, findingsService } from './modules/intelligence/index.js';
import { inventoryFindingSource } from './modules/inventory/index.js';
import { reconciliationService } from './modules/reconciliation/reconciliation.service.js';
import { shopifyService } from './modules/shopify/shopify.service.js';
import { shipmentLinkService } from './modules/shipments/index.js';
import { bostaHistoryImportService, bostaSyncService, bostaWebhookService } from './modules/bosta/index.js';
import { reportScheduleService } from './modules/report-schedules/index.js';
import { syncAlertsService } from './modules/sync-alerts/index.js';
import { tiktokWebhookService } from './modules/tiktok/webhook/tiktok-webhook.service.js';

// No recurring queue scans or commerce reevaluation. A committed queue/event change sends a
// durable signal; failed deliveries retain their explicit retry deadline. Reporting reconciliation
// and retention maintenance are the only daily schedules.
// Money findings read the Money in & out statement, which lives above the intelligence layer, so they plug in here.
findingsService.registerSource(moneyFindingSource);
// Discount codes that cost more than the sale earns, from orders that used one code (AHM-255).
findingsService.registerSource(discountFindingSource);
// Four-week ad channel trends from the daily series the Ads graphs read (AHM-247).
findingsService.registerSource(adsTrendFindingSource);
// Cut / scale / stop decisions per campaign from break-even and what the pixel credits (AHM-251).
// Delivery health imports from ads, so the ad advice gate gets its reader here rather than importing it (AHM-255).
adviceTrustService.useDeliveryHealth(deliveryHealthService);
findingsService.registerSource(adsDecisionFindingSource);
findingsService.registerSource(customerFindingSource);
findingsService.registerSource(deliveryHealthFindingSource);
findingsService.registerSource(storefrontFindingSource);
// Stock-risk and slow-moving findings from the forecast and valuation (AHM-201); also stores each day's forecast for the trend (AHM-199).
findingsService.registerSource(inventoryFindingSource);

const workers = new WorkSignals(
  {
    shopifySync: async () => (await shopifyService.processManualSyncQueue(2)).claimed > 0,
    shopifyWebhook: () =>
      runAsWebhookReconciliation(
        async () => (await shopifyService.processWebhookQueue(20)).claimed > 0,
      ),
    tiktokWebhook: () =>
      runAsWebhookReconciliation(async () => (await tiktokWebhookService.processDue()).claimed > 0),
    // Scheduled report emails: due schedules become deliveries, due deliveries are sent, failed ones retry on their own deadline.
    reportSchedules: async () => (await reportScheduleService.processDue(10)).more,
    authEmail: async () => (await authEmailDeliveryService.processDue(20)).claimed > 0,
    billing: async () => {
      await billingReconciliationService.processAllDue(10);
    },
    reconciliation: async () => (await reconciliationService.processDue(10)).claimed > 0,
    advertising: async () => (await advertisingReconciliationService.processDue(2)).claimed > 0,
    pixelJourney: async () => {
      const [sessions, orders] = await Promise.all([
        pixelJourneyService.repairDirtySessions(100),
        pixelJourneyService.linkPendingOrders(100),
      ]);
      if (sessions.failed) throw new Error('Storefront session repair needs retry');
      return sessions.selected >= 100 || orders.selected >= 100;
    },
    conversionEnqueue: async () => {
      const funnel = await enqueueFunnelEvents(200);
      const purchases = await conversionDeliveryService.enqueuePurchases(500);
      return (
        (funnel.candidates >= 200 && funnel.enqueued > 0) ||
        (purchases.candidates >= 500 && purchases.enqueued > 0)
      );
    },
    conversionDelivery: async () => (await conversionDeliveryService.processDue(25)).claimed > 0,
    pixelBehavior: async () => {
      const result = await pixelBehaviorService.rollupDirtyStores(10);
      const repaired = await pixelRollupStateRepair.repairBehavior(10);
      if (result.failed) throw new Error('Storefront rollup needs retry');
      return result.hasMore || result.storesRolled >= 10 || repaired >= 10;
    },
    pixelAttribution: async () => {
      const result = await pixelAttributionService.rollupDirtyStores(10);
      const repaired = await pixelRollupStateRepair.repairAttribution(10);
      if (result.failed) throw new Error('Storefront rollup needs retry');
      return result.hasMore || result.storesRolled >= 10 || repaired >= 10;
    },
    // Per-line net revenue and COGS behind product-level profit (AHM-241). Rebuilds the orders that are new, changed, or
    // reached by a cost change; signalled by order, line and refund writes and by cost edits, so it never polls.
    productEconomics: async () => (await orderLineEconomicsService.sweep(200)) >= 200,
    // Advisor findings: each store's next 03:00 store-local, or a debounced request after a sync.
    findings: async () => (await findingsService.processDue(2)).claimed > 0,
    // Rates are global, so the earliest store-local 03:00 triggers the refresh (idempotent).
    fxRefresh: async () => {
      await fxService.refresh();
      const next = await fxService.nextRefreshAt();
      await prisma.$executeRaw`SELECT metrico_schedule_work('fxRefresh', ${next}::timestamptz)`;
    },
    retention: async () => {
      // Bosta deliveries are applied when they arrive; this sweep retries any that failed (no worker signal exists for them).
      await bostaWebhookService.processDue(100);
      // Re-read open shipments that webhooks have not mentioned for 6 hours (Bosta documents no webhook retries).
      await bostaSyncService.syncAll(20);
      // Reads past shipments page by page; waits for the daily provider budget instead of failing.
      await bostaHistoryImportService.runDue(10);
      // Orders can sync after their shipment arrived, so retry the exact reference match for waiting shipments.
      const couriers = await prisma.courierConnection.findMany({
        where: { provider: 'BOSTA', status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } },
        select: { storeId: true },
        take: 500,
      });
      for (const { storeId } of couriers) await shipmentLinkService.matchPending(storeId, 100);
      await cleanupExternalPayloads(prisma);
      await pixelService.cleanupExpiredEvents();
      await pixelJourneyService.repairDirtySessions(500);
      await pixelJourneyService.cleanupExpiredSessions();
      await reportDeliveryAlerts();
      // Did the cut, raise or restock work? Reads the numbers for decisions whose review day has passed (AHM-254).
      await findingOutcomeService.processDue(50);
      // Emails Owners and Admins about connections that are stale, paused, need reconnecting or failed to import (once a day each).
      await syncAlertsService.processDaily();
      logger.debug('Completed daily retention maintenance');
    },
  },
  ['billing', 'reconciliation', 'advertising', 'retention', 'findings'],
);

export function startWorkers(): void {
  workers.start();
}
export function workerHealth() {
  return workers.health();
}
export async function stopWorkers(): Promise<void> {
  await workers.stop();
}
