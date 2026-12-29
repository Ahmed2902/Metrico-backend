import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { buyingPlanService } from './buying-plan.service.js';
import { demandService } from './demand.service.js';
import { forecastService } from './forecast.service.js';
import { valuationService } from './valuation.service.js';
import { planningHistoryQuerySchema } from './planning.model.js';
import { planningService } from './planning.service.js';
import { buyingPlanQuerySchema, paymentPaidSchema, purchaseCreateSchema, purchaseListQuerySchema, purchaseParamsSchema, purchasePaymentParamsSchema, purchasePaymentsSchema, purchaseStatusSchema, purchaseUpdateSchema, purchaseNotesSchema, purchaseVatSchema, purchaseCostsSchema, supplierTermsSchema } from './purchase.schema.js';
import { stockPurchaseService } from './purchase.service.js';
import { inventoryParamsSchema, inventoryService, locationSettingSchema } from './inventory.service.js';

// Mounted under /v1/stores/:storeId/inventory. Reads, plus Metrico-side settings: which locations count, and lead time,
// safety buffer and supplier overrides (Owner and Admin), supplier terms and stock purchases (whoever may edit costs).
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
// Stock buying plan, supplier terms and purchases. All of it is about money.
inventoryRouter.get('/buying-plan', requireCapability('viewMoney'), async (req, res) => {
  res.json(await buyingPlanService.read(req.context.storeId!, buyingPlanQuerySchema.parse(req.query)));
});
inventoryRouter.get('/suppliers', requireCapability('viewMoney'), async (req, res) => {
  res.json(await stockPurchaseService.suppliers(req.context.storeId!));
});
inventoryRouter.put('/suppliers/terms', requireCapability('editCosts'), async (req, res) => {
  res.json(await stockPurchaseService.saveTerms(req.context.storeId!, req.context.userId ?? null, supplierTermsSchema.parse(req.body)));
});
inventoryRouter.get('/purchases', requireCapability('viewMoney'), async (req, res) => {
  res.json(await stockPurchaseService.list(req.context.storeId!, purchaseListQuerySchema.parse(req.query)));
});
inventoryRouter.get('/purchases/:id', requireCapability('viewMoney'), async (req, res) => {
  res.json(await stockPurchaseService.get(req.context.storeId!, purchaseParamsSchema.parse(req.params).id));
});
inventoryRouter.post('/purchases', requireCapability('editCosts'), async (req, res) => {
  const { purchase, created } = await stockPurchaseService.create(req.context.storeId!, req.context.userId ?? null, purchaseCreateSchema.parse(req.body));
  res.status(created ? 201 : 200).json(purchase);
});
inventoryRouter.put('/purchases/:id', requireCapability('editCosts'), async (req, res) => {
  res.json(await stockPurchaseService.update(req.context.storeId!, purchaseParamsSchema.parse(req.params).id, purchaseUpdateSchema.parse(req.body)));
});
inventoryRouter.put('/purchases/:id/payments', requireCapability('editCosts'), async (req, res) => {
  res.json(await stockPurchaseService.updatePayments(req.context.storeId!, purchaseParamsSchema.parse(req.params).id, purchasePaymentsSchema.parse(req.body)));
});
inventoryRouter.put('/purchases/:id/notes', requireCapability('editCosts'), async (req, res) => {
  res.json(await stockPurchaseService.setNotes(req.context.storeId!, purchaseParamsSchema.parse(req.params).id, purchaseNotesSchema.parse(req.body).notes));
});
inventoryRouter.put('/purchases/:id/vat', requireCapability('editCosts'), async (req, res) => {
  res.json(await stockPurchaseService.setVat(req.context.storeId!, purchaseParamsSchema.parse(req.params).id, purchaseVatSchema.parse(req.body).vatAmount));
});
inventoryRouter.put('/purchases/:id/costs', requireCapability('editCosts'), async (req, res) => {
  res.json(await stockPurchaseService.setCosts(req.context.storeId!, purchaseParamsSchema.parse(req.params).id, purchaseCostsSchema.parse(req.body)));
});
inventoryRouter.post('/purchases/:id/status', requireCapability('editCosts'), async (req, res) => {
  res.json(await stockPurchaseService.setStatus(req.context.storeId!, purchaseParamsSchema.parse(req.params).id, purchaseStatusSchema.parse(req.body)));
});
inventoryRouter.post('/purchases/:id/payments/:paymentId/paid', requireCapability('editCosts'), async (req, res) => {
  const { id, paymentId } = purchasePaymentParamsSchema.parse(req.params);
  res.json(await stockPurchaseService.setPaid(req.context.storeId!, id, paymentId, paymentPaidSchema.parse(req.body).paidDate));
});
inventoryRouter.get('/:id', async (req, res) => {
  res.json(await inventoryService.detail(req.context.storeId!, inventoryParamsSchema.parse(req.params).id, req.query as never));
});
