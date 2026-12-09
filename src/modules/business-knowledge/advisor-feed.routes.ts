import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { canViewMoney } from '../stores/index.js';
import { statusChangeSchema } from '../intelligence/index.js';
import { advisorFeedService, feedQuerySchema, findingParamsSchema, topQuerySchema } from './advisor-feed.service.js';

// Mounted under /v1/stores/:storeId/findings. Any member reads and triages; only owners and admins close the courier prompt.
export const advisorFeedRouter = Router({ mergeParams: true });
advisorFeedRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

advisorFeedRouter.get('/', async (req, res) => {
  res.json(await advisorFeedService.feed(req.context.storeId!, feedQuerySchema.parse(req.query), canViewMoney(req.context.role)));
});
// Registered before '/:findingId' so "top" is not read as a finding id.
advisorFeedRouter.get('/top', async (req, res) => {
  res.json(await advisorFeedService.top(req.context.storeId!, topQuerySchema.parse(req.query), canViewMoney(req.context.role)));
});
advisorFeedRouter.post('/courier-prompt/dismiss', requireCapability('editSettings'), async (req, res) => {
  res.json(await advisorFeedService.dismissCourierPrompt(req.context.storeId!, req.context.userId ?? null));
});
advisorFeedRouter.get('/:findingId', async (req, res) => {
  const { findingId } = findingParamsSchema.parse(req.params);
  res.json(await advisorFeedService.detail(req.context.storeId!, findingId, canViewMoney(req.context.role)));
});
advisorFeedRouter.post('/:findingId/status', async (req, res) => {
  const { findingId } = findingParamsSchema.parse(req.params);
  res.json(await advisorFeedService.changeStatus(req.context.storeId!, findingId, statusChangeSchema.parse(req.body), req.context.userId ?? null, canViewMoney(req.context.role)));
});
