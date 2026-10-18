import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { analyticsController } from './analytics.controller.js';
import { collectionDetailController } from './collection-detail.controller.js';
import { productDetailSupportController } from './product-detail-support.controller.js';
import { productLeaderboardController } from './product-leaderboard.controller.js';

export const analyticsRouter = Router({ mergeParams: true });
analyticsRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);

analyticsRouter.get('/products', analyticsController.products);
analyticsRouter.get('/products/leaderboard', productLeaderboardController.read);
analyticsRouter.get('/products/images', productDetailSupportController.images);
analyticsRouter.get(
  '/products/:productId/inventory-history',
  productDetailSupportController.inventoryHistory,
);
analyticsRouter.get('/products/:productId', analyticsController.product);
// Provider-neutral Product × Ads routes must precede the legacy dynamic route.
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
