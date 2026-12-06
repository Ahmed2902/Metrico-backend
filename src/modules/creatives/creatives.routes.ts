import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { creativesService, topCreativesQuerySchema } from './creatives.service.js';

export const creativesRouter = Router({ mergeParams: true });
creativesRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);

// Top creatives of the week (06.1) for Home and Ads. Read-only.
creativesRouter.get('/top', async (req, res) => {
  res.json(await creativesService.topCreatives(req.context.storeId!, topCreativesQuerySchema.parse(req.query)));
});
