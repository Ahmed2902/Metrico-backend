import { demoDataMiddleware } from '../demo/index.js';
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import {
  requireActiveSubscription,
  requireBillingEntitlement,
} from '../billing/index.js';
import { intelligenceController } from './core/intelligence.controller.js';
import { inventoryPlanningController } from './inventory-planning/inventory-planning.controller.js';

const allowed = requireCapability('editSettings');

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
  allowed,
  intelligenceController.updateInventoryMode,
);
intelligenceRouter.get('/settings/inventory-planning', inventoryPlanningController.read);
intelligenceRouter.patch(
  '/settings/inventory-planning',
  allowed,
  inventoryPlanningController.update,
);
intelligenceRouter.patch(
  '/recommendations/lifecycle',
  requireBillingEntitlement('ADVERTISING_ANALYTICS'),
  intelligenceController.updateRecommendationLifecycle,
);
