import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { demandService } from './demand.service.js';
import { forecastService } from './forecast.service.js';
import { valuationService } from './valuation.service.js';
import { planningHistoryQuerySchema } from './planning.model.js';
import { planningService } from './planning.service.js';
import { inventoryParamsSchema, inventoryService, locationSettingSchema } from './inventory.service.js';

// Mounted under /v1/stores/:storeId/inventory. Reads, plus Metrico-side settings: which locations count, and lead time,
// safety buffer and supplier overrides (Owner and Admin).
export const inventoryRouter = Router({ mergeParams: true });
inventoryRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

inventoryRouter.get('/', async (req, res) => {
  res.json(await inventoryService.list(req.context.storeId!, req.query as never));
});
inventoryRouter.get('/locations', async (req, res) => {
  res.json(await inventoryService.locations(req.context.storeId!));
});
inventoryRouter.patch('/locations/:id', requireCapability('editSettings'), async (req, res) => {
  const { countsTowardStock } = locationSettingSchema.parse(req.body);
  res.json(await inventoryService.setLocation(req.context.storeId!, inventoryParamsSchema.parse(req.params).id, countsTowardStock));
});
inventoryRouter.get('/demand', async (req, res) => {
  res.json(await demandService.list(req.context.storeId!, req.query as never));
});
inventoryRouter.get('/demand/:id', async (req, res) => {
  res.json(await demandService.detail(req.context.storeId!, inventoryParamsSchema.parse(req.params).id));
});
inventoryRouter.get('/forecast', async (req, res) => {
  res.json(await forecastService.list(req.context.storeId!, req.query as never));
});
inventoryRouter.get('/forecast/:id', async (req, res) => {
  res.json(await forecastService.detail(req.context.storeId!, inventoryParamsSchema.parse(req.params).id));
});
inventoryRouter.get('/valuation', requireCapability('viewMoney'), async (req, res) => {
  res.json(await valuationService.read(req.context.storeId!, req.query as never));
});
inventoryRouter.get('/planning', async (req, res) => {
  res.json(await planningService.settings(req.context.storeId!));
});
inventoryRouter.get('/planning/history', async (req, res) => {
  res.json(await planningService.history(req.context.storeId!, planningHistoryQuerySchema.parse(req.query)));
});
inventoryRouter.get('/planning/variants/:id', async (req, res) => {
  res.json(await planningService.resolve(req.context.storeId!, inventoryParamsSchema.parse(req.params).id));
});
inventoryRouter.put('/planning/overrides', requireCapability('editSettings'), async (req, res) => {
  res.json(await planningService.setOverride(req.context.storeId!, req.context.userId ?? null, req.body));
});
inventoryRouter.delete('/planning/overrides/:id', requireCapability('editSettings'), async (req, res) => {
  res.json(await planningService.removeOverride(req.context.storeId!, req.context.userId ?? null, inventoryParamsSchema.parse(req.params).id));
});
inventoryRouter.get('/:id', async (req, res) => {
  res.json(await inventoryService.detail(req.context.storeId!, inventoryParamsSchema.parse(req.params).id, req.query as never));
});
