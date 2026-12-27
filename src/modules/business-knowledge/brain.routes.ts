import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { historyQuerySchema, sectionParamsSchema, updateBodySchema } from './brain.schema.js';
import { canViewMoney } from '../stores/index.js';
import { hideBrainHistoryText, hideBrainText } from './brain-visibility.js';
import { brainService } from './brain.service.js';

// Mounted under /v1/stores/:storeId/business-brain. Any member reads, without the rules and notes when they may not see money; only owners and admins write.
export const brainRouter = Router({ mergeParams: true });
brainRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

brainRouter.get('/', async (req, res) => {
  const read = await brainService.read(req.context.storeId!);
  res.json(canViewMoney(req.context.role) ? read : hideBrainText(read));
});
brainRouter.get('/:section/history', async (req, res) => {
  const { section } = sectionParamsSchema.parse(req.params);
  const history = await brainService.history(req.context.storeId!, section, historyQuerySchema.parse(req.query).limit);
  res.json(canViewMoney(req.context.role) ? history : hideBrainHistoryText(history));
});
brainRouter.put('/:section', requireCapability('editSettings'), async (req, res) => {
  const { section } = sectionParamsSchema.parse(req.params);
  const body = updateBodySchema.parse(req.body);
  res.json(await brainService.update(req.context.storeId!, req.context.userId ?? null, section, body.value, body.expectedVersion));
});
