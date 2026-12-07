import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { deliveryHealthService } from './delivery-health.service.js';

// Mounted under /v1/stores/:storeId/event-delivery. Read-only. The same read backs the MCP tool `metrico_get_event_delivery`.
export const deliveryHealthRouter = Router({ mergeParams: true });
deliveryHealthRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

deliveryHealthRouter.get('/', async (req, res) => {
  res.json(await deliveryHealthService.read(req.context.storeId!, req.query as never));
});
