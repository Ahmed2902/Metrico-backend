import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { sessionParamsSchema, storefrontService } from './storefront.service.js';

// Mounted under /v1/stores/:storeId/tracking. Read-only. The same reads back the MCP tool `metrico_get_tracking`.
export const storefrontRouter = Router({ mergeParams: true });
storefrontRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

storefrontRouter.get('/funnel', async (req, res) => {
  res.json(await storefrontService.funnel(req.context.storeId!, req.query as never));
});
storefrontRouter.get('/funnel/leaks', async (req, res) => {
  res.json(await storefrontService.leaks(req.context.storeId!, req.query as never));
});
storefrontRouter.get('/campaign-funnel', async (req, res) => {
  res.json(await storefrontService.campaignChains(req.context.storeId!));
});
storefrontRouter.get('/sessions', async (req, res) => {
  res.json(await storefrontService.sessions(req.context.storeId!, req.query as never));
});
storefrontRouter.get('/sessions/:id', async (req, res) => {
  res.json(await storefrontService.session(req.context.storeId!, sessionParamsSchema.parse(req.params).id));
});
storefrontRouter.get('/attribution', async (req, res) => {
  res.json(await storefrontService.attribution(req.context.storeId!, req.query as never));
});
