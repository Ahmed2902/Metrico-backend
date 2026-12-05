import { demoDataMiddleware } from '../demo/demo.middleware.js';
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireRole, requireStoreMembership } from '../../middleware/store.middleware.js';
import {
  requireActiveSubscription,
  requireBillingEntitlement,
} from '../billing/billing.middleware.js';
import { intelligenceController } from './core/intelligence.controller.js';
import { inventoryPlanningController } from './inventory-planning/inventory-planning.controller.js';

const ownerOrAdmin = requireRole('OWNER', 'ADMIN');

export const intelligenceRouter = Router({ mergeParams: true });
intelligenceRouter.use(
  requireAuth,
  requireStoreMembership,
  requireActiveSubscription,
  demoDataMiddleware,
);

intelligenceRouter.get(
  '/snapshot',
  requireBillingEntitlement('ADVERTISING_ANALYTICS'),
  intelligenceController.snapshot,
);
intelligenceRouter.get('/settings', intelligenceController.settings);
intelligenceRouter.patch(
  '/settings/inventory',
  ownerOrAdmin,
  intelligenceController.updateInventoryMode,
);
intelligenceRouter.get('/settings/inventory-planning', inventoryPlanningController.read);
intelligenceRouter.patch(
  '/settings/inventory-planning',
  ownerOrAdmin,
  inventoryPlanningController.update,
);
intelligenceRouter.patch(
  '/recommendations/lifecycle',
  requireBillingEntitlement('ADVERTISING_ANALYTICS'),
  intelligenceController.updateRecommendationLifecycle,
);
