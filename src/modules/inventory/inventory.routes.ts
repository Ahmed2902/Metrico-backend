import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireRole, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { demandService } from './demand.service.js';
import { inventoryParamsSchema, inventoryService, locationSettingSchema } from './inventory.service.js';

// Mounted under /v1/stores/:storeId/inventory. Reads, plus one Metrico-side setting (which locations count).
export const inventoryRouter = Router({ mergeParams: true });
inventoryRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

inventoryRouter.get('/', async (req, res) => {
  res.json(await inventoryService.list(req.context.storeId!, req.query as never));
});
inventoryRouter.get('/locations', async (req, res) => {
  res.json(await inventoryService.locations(req.context.storeId!));
});
inventoryRouter.patch('/locations/:id', requireRole('OWNER', 'ADMIN'), async (req, res) => {
  const { countsTowardStock } = locationSettingSchema.parse(req.body);
  res.json(await inventoryService.setLocation(req.context.storeId!, inventoryParamsSchema.parse(req.params).id, countsTowardStock));
});
inventoryRouter.get('/demand', async (req, res) => {
  res.json(await demandService.list(req.context.storeId!, req.query as never));
});
inventoryRouter.get('/demand/:id', async (req, res) => {
  res.json(await demandService.detail(req.context.storeId!, inventoryParamsSchema.parse(req.params).id));
});
inventoryRouter.get('/:id', async (req, res) => {
  res.json(await inventoryService.detail(req.context.storeId!, inventoryParamsSchema.parse(req.params).id, req.query as never));
});
