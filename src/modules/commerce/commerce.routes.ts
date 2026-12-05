import { demoDataMiddleware } from '../demo/demo.middleware.js';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { analyticsRangeQuerySchema } from '../analytics-core/schema/analytics.schema.js';
import { commerceService } from './commerce.service.js';

export const commerceRouter = Router({ mergeParams: true });
commerceRouter.use(
  requireAuth,
  requireStoreMembership,
  requireActiveSubscription,
  demoDataMiddleware,
);
const query = analyticsRangeQuerySchema.safeExtend({
  fresh: z.enum(['true', 'false']).default('false'),
});
commerceRouter.get('/snapshot', async (req, res) => {
  const input = query.parse(req.query);
  const storeId = req.context.storeId!;
  if (input.from && input.to) {
    res.json(
      await commerceService.rangeFindings(storeId, input.from, input.to, input.fresh === 'true'),
    );
  } else {
    if (input.fresh === 'true') await commerceService.read(storeId, input.days, true);
    res.json(await commerceService.findings(storeId, input.days));
  }
});
commerceRouter.get('/briefs', async (req, res) => {
  res.json(await commerceService.briefs(req.context.storeId!));
});
commerceRouter.patch('/findings', async (req, res) => {
  const input = z
    .object({
      key: z.string().min(1).max(400),
      state: z.enum(['OPEN', 'REVIEWED', 'DISMISSED', 'RESOLVED']),
    })
    .strict()
    .parse(req.body);
  await commerceService.updateFinding(req.context.storeId!, input.key, input.state);
  res.json({ key: input.key, state: input.state });
});
