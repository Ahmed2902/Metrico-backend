import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { demoDataMiddleware } from '../demo/index.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { customersQuerySchema, customersService } from './customers.service.js';

export const customersRouter = Router({ mergeParams: true });
customersRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

// Customers (05.1, 05.2): new vs returning, repeat rate, cohorts and lifetime value, with a comparison period.
// Customers are never returned: only counts, rates and amounts.
customersRouter.get('/', async (req, res) => {
  res.json(await customersService.read(req.context.storeId!, customersQuerySchema.parse(req.query)));
});

// Retention of the customers each paid campaign won (AHM-261). Carries contribution per customer, so it needs the money capability.
customersRouter.get('/campaigns', requireCapability('viewMoney'), async (req, res) => {
  res.json(await customersService.campaignRetention(req.context.storeId!));
});

// What discounts cost in margin and whether discount buyers come back (AHM-309). Money and aggregates only.
customersRouter.get('/discounts', requireCapability('viewMoney'), async (req, res) => {
  res.json(await customersService.discounts(req.context.storeId!, customersQuerySchema.parse(req.query)));
});
