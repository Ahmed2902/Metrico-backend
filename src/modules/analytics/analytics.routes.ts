import { demoDataMiddleware } from '../demo/index.js';
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import {
  requireActiveSubscription,
  requireBillingEntitlement,
} from '../billing/index.js';
import { adExposureController } from './ad-exposure/ad-exposure.controller.js';
import { advertisingDailyController } from './advertising-analytics/advertising-daily.controller.js';
import { analyticsController } from './core/analytics.controller.js';
import { collectionDetailController } from './collections/collection-detail.controller.js';
import { dashboardController } from './dashboard/dashboard.controller.js';
import { performanceAnalyticsController } from './dashboard/performance-analytics.controller.js';
import { productDetailSupportController } from './commerce/product-detail-support.controller.js';
import { productLeaderboardController } from './product-leaderboard/product-leaderboard.controller.js';
import { reportController } from './reports/report.controller.js';
import { tiktokMonitorController } from './tiktok-monitor/tiktok-monitor.controller.js';
import { unifiedAnalyticsController } from './core/product-ads-analytics.controller.js';
import { adManagerController } from './advertising-analytics/ad-manager.controller.js';

export const analyticsRouter = Router({ mergeParams: true });
analyticsRouter.use(
  requireAuth,
  requireStoreMembership,
  requireActiveSubscription,
  demoDataMiddleware,
);

// Plan checks run before cached reads and inside the real billing context, including Demo.
// Campaign-level advertising analytics are open to every plan. Ad-level, creative and
// product × ads reads need Pro (the `productAds` entitlement).
analyticsRouter.use(
  [
    '/ads',
    '/creatives',
    '/ad-exposure',
    '/product-ads',
    '/tiktok-monitor',
    '/advertising/unified/ads',
    '/advertising/unified/creatives',
  ],
  requireBillingEntitlement('PRODUCT_ADS'),
);

analyticsRouter.get('/dashboard', dashboardController.read);
analyticsRouter.get('/report', reportController.read);
analyticsRouter.get('/overview', analyticsController.overview);
analyticsRouter.get('/performance', performanceAnalyticsController.daily);
analyticsRouter.get('/products', analyticsController.products);
analyticsRouter.get('/products/leaderboard', productLeaderboardController.read);
analyticsRouter.get('/products/images', productDetailSupportController.images);
analyticsRouter.get('/products/catalog', productDetailSupportController.catalog);
analyticsRouter.get(
  '/products/:productId/inventory-history',
  productDetailSupportController.inventoryHistory,
);
analyticsRouter.get('/products/:productId', analyticsController.product);
// Provider-neutral Product × Ads routes must precede the legacy dynamic route.
analyticsRouter.get('/product-ads/unified', unifiedAnalyticsController.productAdsList);
analyticsRouter.get('/product-ads/unified/:productId', unifiedAnalyticsController.productAdsDetail);
analyticsRouter.get('/product-ads', analyticsController.productAds);
analyticsRouter.get('/product-ads/:productId', analyticsController.productAdsProduct);
analyticsRouter.get('/ad-exposure', adExposureController.list);
analyticsRouter.get('/ad-exposure/:adId', adExposureController.detail);
analyticsRouter.get('/collections', analyticsController.collections);
analyticsRouter.get(
  '/collections/:collectionId/performance',
  analyticsController.collectionPerformance,
);
analyticsRouter.get('/collections/:collectionId', collectionDetailController.read);
analyticsRouter.get('/customers', analyticsController.customers);
analyticsRouter.get('/inventory', analyticsController.inventory);

// Frozen provider-neutral frontend contracts. Legacy Meta-shaped surfaces remain available during
// the staged frontend cutover, but new frontend work should consume these unified endpoints.
analyticsRouter.get('/unified/home', unifiedAnalyticsController.home);
analyticsRouter.get('/unified/decisions', unifiedAnalyticsController.decisionList);
analyticsRouter.get('/unified/data-quality', unifiedAnalyticsController.dataQuality);
analyticsRouter.get('/advertising/unified', unifiedAnalyticsController.advertisingOverview);
analyticsRouter.get('/advertising/unified/daily', advertisingDailyController.read);
// Ad manager table. Campaign view is open to every plan; the ad view needs Pro like the ad list.
analyticsRouter.get(
  '/advertising/unified/manager',
  (req, res, next) => (req.query.level === 'ad' ? requireBillingEntitlement('PRODUCT_ADS')(req, res, next) : next()),
  adManagerController.read,
);
analyticsRouter.get('/advertising/unified/campaigns', unifiedAnalyticsController.campaigns);
analyticsRouter.get('/advertising/unified/groups', unifiedAnalyticsController.groups);
analyticsRouter.get('/advertising/unified/ads', unifiedAnalyticsController.ads);
analyticsRouter.get('/advertising/unified/creatives', unifiedAnalyticsController.creatives);
analyticsRouter.get('/advertising', analyticsController.advertising);
analyticsRouter.get('/tiktok-monitor', tiktokMonitorController.read);
analyticsRouter.get('/campaigns', analyticsController.campaigns);
analyticsRouter.get('/campaigns/:campaignId', analyticsController.campaign);
analyticsRouter.get('/adsets', analyticsController.adSets);
analyticsRouter.get('/adsets/:adSetId', analyticsController.adSet);
analyticsRouter.get('/ads', analyticsController.ads);
analyticsRouter.get('/ads/:adId', analyticsController.ad);
analyticsRouter.get('/creatives', analyticsController.creatives);
analyticsRouter.get('/creatives/:creativeId', analyticsController.creative);
