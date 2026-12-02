import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { syncHealthService } from './sync-health.service.js';

export const syncHealthRouter = Router({ mergeParams: true });
syncHealthRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);
syncHealthRouter.get('/', async (req, res) => {
  res.json(await syncHealthService.read(req.context.storeId!));
});
