import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { requireActiveSubscription } from '../billing/index.js';
import { businessPerformanceService } from './business-performance.service.js';
import { moneyQuerySchema, moneyService } from './money.service.js';

export const businessPerformanceRouter = Router({ mergeParams: true });
businessPerformanceRouter.use(requireAuth, requireStoreMembership, requireCapability('viewMoney'), requireActiveSubscription);

businessPerformanceRouter.get('/', async (req, res) => {
  const range = analyticsRangeQuerySchema.parse(req.query);
  res.json(await businessPerformanceService.read(req.context.storeId!, range));
});

// Money in & out (04.6): gross sales to net profit, grouped by day, week or month, with a comparison period.
businessPerformanceRouter.get('/money', async (req, res) => {
  res.json(await moneyService.read(req.context.storeId!, moneyQuerySchema.parse(req.query)));
});
