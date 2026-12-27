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
import { courierReturnChargeService, orderLineEconomicsService, vatSwitchService } from './modules/costs/index.js';
import './outcome-measurers.js';
import './finding-sources.js';
import { findingOutcomeService, findingsService } from './modules/intelligence/index.js';
import { reconciliationService } from './modules/reconciliation/reconciliation.service.js';
import { shopifyService } from './modules/shopify/shopify.service.js';
import { shipmentLinkService } from './modules/shipments/index.js';
import { bostaHistoryImportService, bostaSyncService, bostaWebhookService } from './modules/bosta/index.js';
import { gatewayFeesService } from './modules/payment-gateways/index.js';
import { reportScheduleService } from './modules/report-schedules/index.js';
import { businessAlertsService, urgentAlertsService } from './modules/business-alerts/index.js';
import { syncAlertsService } from './modules/sync-alerts/index.js';
import { tiktokWebhookService } from './modules/tiktok/webhook/tiktok-webhook.service.js';

// No recurring queue scans or commerce reevaluation. A committed queue/event change sends a
// durable signal; failed deliveries retain their explicit retry deadline. Reporting reconciliation
// and retention maintenance are the only daily schedules; urgent alerts and reading Bosta and Paymob are the only hourly ones.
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
    // The one hourly check: a short list of problems that cannot wait for 03:00, from stored data, for stores that turned alerts on (AHM-299).
    urgentAlerts: async () => {
      // Booked first, so a failed run is retried by the signal queue and never ends the hourly rhythm.
      const next = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + 3_600_000 + 5 * 60_000);
      await prisma.$executeRaw`SELECT metrico_schedule_work('urgentAlerts', ${next}::timestamptz)`;
      await urgentAlertsService.processHourly();
    },
    // Bosta sends no fee and documents no webhook retries: read finished shipments for their fee and silent open ones, then past ones page by page.
    courierSync: async () => {
      const next = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + 3_600_000 + 20 * 60_000);
      await prisma.$executeRaw`SELECT metrico_schedule_work('courierSync', ${next}::timestamptz)`;
      await bostaSyncService.syncAll();
      await bostaHistoryImportService.runDue(10);
    },
    // What Paymob took from each card payment: its webhook does not say.
    gatewayFees: async () => {
      const next = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + 3_600_000 + 40 * 60_000);
      await prisma.$executeRaw`SELECT metrico_schedule_work('gatewayFees', ${next}::timestamptz)`;
      await gatewayFeesService.readAll();
    },
    // Takes VAT out of sales and profit, store by store, once a store's orders and refunds allow it. Daily, and after an order history was read.
    vatSwitch: async () => {
      await vatSwitchService.processAll();
    },
    retention: async () => {
      // Bosta deliveries are applied when they arrive; this sweep retries any that failed (no worker signal exists for them).
      await bostaWebhookService.processDue(100);
      // Orders can sync after their shipment arrived, so retry the exact reference match for waiting shipments.
      const couriers = await prisma.courierConnection.findMany({
        where: { provider: 'BOSTA', status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } },
        select: { storeId: true },
        take: 500,
      });
      for (const { storeId } of couriers) await shipmentLinkService.matchPending(storeId, 100);
      // A parcel that came back with a courier fee becomes a return-shipping cost, once (AHM-266).
      await courierReturnChargeService.sweep(200);
      await cleanupExternalPayloads(prisma);
      await pixelService.cleanupExpiredEvents();
      await pixelJourneyService.repairDirtySessions(500);
      await pixelJourneyService.cleanupExpiredSessions();
      await reportDeliveryAlerts();
      // Did the cut, raise or restock work? Reads the numbers for decisions whose review day has passed (AHM-254).
      await findingOutcomeService.processDue(50);
      // Emails Owners and Admins about connections that are stale, paused, need reconnecting or failed to import (once a day each).
      await syncAlertsService.processDaily();
      // Stock, spend-without-sales, sales drops and weak return on ad spend, for stores that turned business alerts on (once a week each).
      await businessAlertsService.processDaily();
      logger.debug('Completed daily retention maintenance');
    },
  },
  ['billing', 'reconciliation', 'advertising', 'retention', 'findings', 'vatSwitch'],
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
