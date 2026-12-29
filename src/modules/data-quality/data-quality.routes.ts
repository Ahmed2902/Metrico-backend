import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { dataQualityService } from './data-quality.service.js';

// Mounted under /v1/stores/:storeId/data-quality.
export const dataQualityRouter = Router({ mergeParams: true });
dataQualityRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

dataQualityRouter.get('/', async (req, res) => {
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
  res.json(await dataQualityService.read(req.context.storeId!, days));
});
