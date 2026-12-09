import './outcome-measurers.js';
import { restrictMoneyResponse } from './middleware/money-access.middleware.js';
import { setupStatusRouter } from './modules/setup-status/index.js';
import { demoRouter } from './modules/demo/demo.routes.js';
import { registerDemoDatasetStep } from './modules/demo/demo.service.js';
import { orderLineEconomicsService } from './modules/costs/index.js';
import { rejectDemoMutations } from './modules/demo/demo.middleware.js';
import { advertisingReconciliationRouter } from './modules/advertising/reconciliation/advertising-reconciliation.routes.js';
import { conversionDeliveryRouter } from './modules/conversion-delivery/conversion-delivery.routes.js';
import { intelligenceRouter } from './modules/intelligence/intelligence.routes.js';
import { metaRouter, metaStoreRouter } from './modules/meta/meta.routes.js';
import { bostaRouter, bostaStoreRouter } from './modules/bosta/index.js';
import { deliveryRouter } from './modules/delivery/index.js';
import { shipmentRouter } from './modules/shipments/index.js';
import { orderDetailRouter } from './modules/orders/index.js';
import { dataQualityRouter } from './modules/data-quality/index.js';
import { exportRouter } from './modules/exports/index.js';
import { publicReportRouter, reportLinkRouter } from './modules/report-links/index.js';
import { reportScheduleRouter, reportUnsubscribeRouter } from './modules/report-schedules/index.js';
import { reportRouter } from './modules/reports/index.js';
import { memberListRouter, teamRouter } from './modules/team/team.routes.js';
import { savedViewRouter } from './modules/saved-views/index.js';
import { tiktokRouter, tiktokStoreRouter } from './modules/tiktok/tiktok.routes.js';
import { commerceRouter } from './modules/commerce/commerce.routes.js';
import { geoRouter } from './modules/geo/geo.routes.js';
import { costRouter } from './modules/costs/index.js';
import { regionRouter } from './modules/regions/index.js';
import { googleAdsRouter, googleAdsStoreRouter } from './modules/google-ads/google-ads.routes.js';
import { Router } from 'express';
import { analyticsRouter } from './modules/analytics/analytics.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { billingRouter } from './modules/billing/billing.routes.js';
import { integrationRouter } from './modules/integrations/integration.routes.js';
import { metaBetaAccessStoreRouter } from './modules/meta-beta-access/meta-beta-access.routes.js';
import { mcpOAuthRouter } from './modules/mcp/oauth/mcp-oauth.routes.js';
import { mcpRouter } from './modules/mcp/mcp.routes.js';
import { aiConnectionsRouter } from './modules/mcp/index.js';
import { pixelPublicRouter, pixelStoreRouter } from './modules/pixel/pixel.routes.js';
import { shopifyRouter, shopifyStoreRouter } from './modules/shopify/shopify.routes.js';
import { advisorFeedRouter, brainRouter } from './modules/business-knowledge/index.js';
import { businessPerformanceRouter } from './modules/business-performance/business-performance.routes.js';
import { adsRouter } from './modules/ads/ads.routes.js';
import { deliveryHealthRouter } from './modules/delivery-health/delivery-health.routes.js';
import { storefrontRouter } from './modules/storefront/storefront.routes.js';
import { inventoryRouter } from './modules/inventory/inventory.routes.js';
import { creativesRouter } from './modules/creatives/creatives.routes.js';
import { customersRouter } from './modules/customers/customers.routes.js';
import { featureFlagRouter } from './modules/feature-flags/feature-flags.routes.js';
import { syncHealthRouter } from './modules/sync-health/sync-health.routes.js';
import { storeRouter } from './modules/stores/store.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { recordAudit } from './modules/audit/audit.middleware.js';
import { auditRouter } from './modules/audit/audit.routes.js';

// The demo database has no worker, so its per-line economics (behind every product profit) are built once when it is seeded.
registerDemoDatasetStep(async () => {
  for (let pass = 0; pass < 50; pass++) if ((await orderLineEconomicsService.sweep(500)) === 0) break;
});

const router = Router();
router.use(rejectDemoMutations);
router.get('/', (_req, res) => {
  res.setHeader('cache-control', 'no-store');
  const revision = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GIT_COMMIT_SHA;
  if (revision) res.setHeader('x-stride-revision', revision);
  res.status(200).json({
    service: 'stride-api',
    status: 'ok',
    api: '/v1',
    mcp: '/mcp',
    health: { live: '/health/live', ready: '/health/ready' },
  });
});

router.use(mcpOAuthRouter);
router.use(mcpRouter);
router.use('/health', healthRouter);
router.use('/v1/auth', authRouter);
router.use('/v1/pixel', pixelPublicRouter);
router.use('/v1/integrations/shopify', shopifyRouter);
router.use('/v1/stores/:storeId', recordAudit);
router.use('/v1/stores/:storeId', restrictMoneyResponse);
router.use('/v1/stores/:storeId/demo', demoRouter);
router.use('/v1/stores/:storeId/audit', auditRouter);
router.use('/v1/stores/:storeId/billing', billingRouter);
router.use('/v1/stores/:storeId/setup', setupStatusRouter);
router.use('/v1/stores/:storeId/integrations/shopify', shopifyStoreRouter);
router.use('/v1/stores/:storeId/integrations', integrationRouter);
router.use('/v1/stores/:storeId/analytics', analyticsRouter);
router.use('/v1/stores/:storeId/pixel', pixelStoreRouter);
router.use('/v1/stores/:storeId/commerce', commerceRouter);
router.use('/v1/stores/:storeId/delivery', deliveryRouter);
router.use('/v1/stores/:storeId/shipments', shipmentRouter);
router.use('/v1/stores/:storeId/orders', orderDetailRouter);
router.use('/v1/stores/:storeId/data-quality', dataQualityRouter);
router.use('/v1/stores/:storeId/reports', reportRouter);
router.use('/v1/stores/:storeId/exports', exportRouter);
router.use('/v1/stores/:storeId/members', memberListRouter);
router.use('/v1/stores/:storeId/team', teamRouter);
router.use('/v1/stores/:storeId/report-links', reportLinkRouter);
router.use('/v1/public/reports', publicReportRouter);
router.use('/v1/stores/:storeId/report-schedules', reportScheduleRouter);
router.use('/v1/public/report-schedules', reportUnsubscribeRouter);
router.use('/v1/stores/:storeId/saved-views', savedViewRouter);
router.use('/v1/stores/:storeId/ai-connections', aiConnectionsRouter);
router.use('/v1/stores/:storeId/geo', geoRouter);
router.use('/v1/stores/:storeId/costs', costRouter);
router.use('/v1/stores/:storeId/regions', regionRouter);
router.use('/v1/integrations/meta', metaRouter);
router.use('/v1/integrations/tiktok', tiktokRouter);
router.use('/v1/integrations/google-ads', googleAdsRouter);
router.use('/v1/integrations/bosta', bostaRouter);
router.use('/v1/stores/:storeId/integrations/meta/beta-access', metaBetaAccessStoreRouter);
router.use('/v1/stores/:storeId/integrations/meta', metaStoreRouter);
router.use('/v1/stores/:storeId/integrations/tiktok', tiktokStoreRouter);
router.use('/v1/stores/:storeId/integrations/google-ads', googleAdsStoreRouter);
router.use('/v1/stores/:storeId/integrations/bosta', bostaStoreRouter);
router.use('/v1/stores/:storeId/advertising/reconciliation', advertisingReconciliationRouter);
router.use('/v1/stores/:storeId/intelligence', intelligenceRouter);
router.use('/v1/stores/:storeId/conversion-delivery', conversionDeliveryRouter);
router.use('/v1/stores/:storeId/attribution', conversionDeliveryRouter);
router.use('/v1/stores/:storeId/feature-flags', featureFlagRouter);
router.use('/v1/stores/:storeId/business-performance', businessPerformanceRouter);
router.use('/v1/stores/:storeId/customers', customersRouter);
router.use('/v1/stores/:storeId/creatives', creativesRouter);
router.use('/v1/stores/:storeId/ads', adsRouter);
router.use('/v1/stores/:storeId/event-delivery', deliveryHealthRouter);
router.use('/v1/stores/:storeId/tracking', storefrontRouter);
router.use('/v1/stores/:storeId/inventory', inventoryRouter);
router.use('/v1/stores/:storeId/business-brain', brainRouter);
router.use('/v1/stores/:storeId/findings', advisorFeedRouter);
router.use('/v1/stores/:storeId/sync-health', syncHealthRouter);
router.use('/v1/stores', storeRouter);

export { router };
