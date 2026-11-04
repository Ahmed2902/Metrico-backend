import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { demoDataMiddleware } from '../demo/demo.middleware.js';
import { geoOverview } from './geo.service.js';

export const geoRouter = Router({ mergeParams: true });
geoRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);
geoRouter.get('/overview', async (req, res) => {
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).parse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(200).json(await geoOverview(req.context.storeId!, days));
});
