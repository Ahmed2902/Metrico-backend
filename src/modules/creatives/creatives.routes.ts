import { z } from 'zod';
import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { creativeAnalysisQuerySchema, creativesService, topCreativesQuerySchema } from './creatives.service.js';

export const creativesRouter = Router({ mergeParams: true });
creativesRouter.use(requireAuth, requireStoreMembership, requireCapability('viewMoney'), requireActiveSubscription, demoDataMiddleware);

// Top creatives of the week (06.1) for Home and Ads. Read-only.
creativesRouter.get('/top', async (req, res) => {
  res.json(await creativesService.topCreatives(req.context.storeId!, topCreativesQuerySchema.parse(req.query)));
});

// Hook, hold, retention, funnel and diagnosis per creative (AHM-242). Read-only.
creativesRouter.get('/analysis', async (req, res) => {
  res.json(await creativesService.analysis(req.context.storeId!, creativeAnalysisQuerySchema.parse(req.query)));
});
creativesRouter.get('/analysis/:adId', async (req, res) => {
  const adId = z.string().uuid().parse(req.params.adId);
  res.json(await creativesService.analysisDetail(req.context.storeId!, adId, creativeAnalysisQuerySchema.parse(req.query)));
});

// One read per creative: hook, hold, curve in seconds, weekly series and evidence limits (AHM-259). Read-only.
creativesRouter.get('/reads', async (req, res) => {
  const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(60).default(25) }).parse(req.query);
  res.json(await creativesService.creativeReads(req.context.storeId!, { limit }));
});
