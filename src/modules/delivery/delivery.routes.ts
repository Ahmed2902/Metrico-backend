import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { courierModeService } from './courier-mode.js';
import { deliveryService } from './delivery.service.js';

// Mounted under /v1/stores/:storeId/delivery.
export const deliveryRouter = Router({ mergeParams: true });
deliveryRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

deliveryRouter.get('/mode', async (req, res) => {
  res.json({ courierMode: await courierModeService.get(req.context.storeId!) });
});
deliveryRouter.get('/overview', async (req, res) => {
  const range = analyticsRangeQuerySchema.parse(req.query);
  res.json(await deliveryService.overview(req.context.storeId!, range));
});
