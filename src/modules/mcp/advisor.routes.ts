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

type VerdictPart = { available: true; data: unknown[] } | { available: false; reason: string } | null | undefined;

/** The app's flat shape: `items` is always an array (campaigns for "campaigns" and "all", products for "products"), and a part the server could not read is said in `unavailableReason`, never as an empty list that looks like "nothing to do". */
export function shapeVerdictsForApp(scope: 'all' | 'products' | 'campaigns', result: unknown) {
  const raw = (result ?? {}) as { days?: number; targets?: unknown; products?: VerdictPart; campaigns?: VerdictPart; note?: string };
  const rows = (part: VerdictPart) => (part && part.available ? part.data : []);
  const reason = (part: VerdictPart) => (part && !part.available ? part.reason : null);
  const main = scope === 'products' ? raw.products : raw.campaigns;
  return {
    scope,
    days: raw.days ?? null,
    targets: raw.targets ?? null,
    items: rows(main),
    products: scope === 'all' ? rows(raw.products) : [],
    unavailableReason: reason(main) ?? (scope === 'all' ? reason(raw.products) : null),
    note: raw.note ?? null,
  };
}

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
  const query = verdictQuery.parse(req.query);
  res.json(shapeVerdictsForApp(query.scope ?? 'all', await callAdvisorTool(req.context.storeId!, 'metrico_get_verdicts', query)));
});
