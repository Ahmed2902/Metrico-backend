import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { historyQuerySchema, sectionParamsSchema, updateBodySchema } from './brain.schema.js';
import { brainService } from './brain.service.js';

// Mounted under /v1/stores/:storeId/business-brain. Any member reads; only owners and admins write.
export const brainRouter = Router({ mergeParams: true });
brainRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);

brainRouter.get('/', async (req, res) => {
  res.json(await brainService.read(req.context.storeId!));
});
brainRouter.get('/:section/history', async (req, res) => {
  const { section } = sectionParamsSchema.parse(req.params);
  res.json(await brainService.history(req.context.storeId!, section, historyQuerySchema.parse(req.query).limit));
});
brainRouter.put('/:section', requireCapability('editSettings'), async (req, res) => {
  const { section } = sectionParamsSchema.parse(req.params);
  const body = updateBodySchema.parse(req.body);
  res.json(await brainService.update(req.context.storeId!, req.context.userId ?? null, section, body.value, body.expectedVersion));
});
