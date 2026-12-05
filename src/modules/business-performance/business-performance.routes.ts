import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { analyticsRangeQuerySchema } from '../analytics-core/schema/analytics.schema.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { businessPerformanceService } from './business-performance.service.js';

export const businessPerformanceRouter = Router({ mergeParams: true });
businessPerformanceRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);

businessPerformanceRouter.get('/', async (req, res) => {
  const range = analyticsRangeQuerySchema.parse(req.query);
  res.json(await businessPerformanceService.read(req.context.storeId!, range));
});
