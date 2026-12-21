import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { callAdvisorTool, daysInput } from './tools/advisor-mcp-tools.js';

const limitQuery = z.object({ limit: z.coerce.number().int().min(1).max(20).optional() });
const daysQuery = z.object({ days: z.coerce.number().int().min(1).max(90).optional() });
const verdictQuery = z.object({ scope: z.enum(['all', 'products', 'campaigns']).optional(), days: z.coerce.number().int().min(1).max(90).optional(), limit: z.coerce.number().int().min(1).max(50).optional() });

// The same composite reads the connected AI uses, for the app's own screens (the "what to do next" card on Home). Read only.
// Verdicts and the action queue carry money, so the money capability is needed, like the AI tools.
export const advisorRouter = Router({ mergeParams: true });
advisorRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, requireCapability('viewMoney'), demoDataMiddleware);

advisorRouter.get('/brief', async (req, res) => {
  res.json(await callAdvisorTool(req.context.storeId!, 'metrico_get_daily_brief', daysInput.parse(daysQuery.parse(req.query))));
});
advisorRouter.get('/actions', async (req, res) => {
  res.json(await callAdvisorTool(req.context.storeId!, 'metrico_get_action_queue', limitQuery.parse(req.query)));
});
advisorRouter.get('/verdicts', async (req, res) => {
  res.json(await callAdvisorTool(req.context.storeId!, 'metrico_get_verdicts', verdictQuery.parse(req.query)));
});
