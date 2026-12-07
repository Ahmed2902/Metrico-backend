import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { requireActiveSubscription } from '../billing/index.js';
import {
  cogsOverrideInputSchema,
  cogsOverrideQuerySchema,
  costItemCreateSchema,
  costItemVersionSchema,
  endSchema,
  idParamsSchema,
  itemKeyParamsSchema,
  orderParamsSchema,
} from './cost.schema.js';
import { costService } from './cost.service.js';
import { shippingSettingInputSchema } from './shipping.schema.js';
import { shippingCostService } from './shipping.service.js';
import { feeRuleEndSchema, feeRuleInputSchema, gatewayKeyParamsSchema } from './payment-fee.schema.js';
import { paymentFeeService } from './payment-fee.service.js';

const allowed = requireCapability('editCosts');

// Mounted under /v1/stores/:storeId/costs. Everyone who may see money reads; only those who may edit costs change anything (04.1).
export const costRouter = Router({ mergeParams: true });
costRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, requireCapability('viewMoney'));

costRouter.get('/cogs-overrides', async (req, res) => {
  res.json({ overrides: await costService.listOverrides(req.context.storeId!, cogsOverrideQuerySchema.parse(req.query)) });
});
costRouter.put('/cogs-overrides', allowed, async (req, res) => {
  res.json(await costService.setOverride(req.context.storeId!, req.context.userId ?? null, cogsOverrideInputSchema.parse(req.body)));
});
costRouter.post('/cogs-overrides/:id/end', allowed, async (req, res) => {
  const { id } = idParamsSchema.parse(req.params);
  res.json(await costService.endOverride(req.context.storeId!, id, endSchema.parse(req.body ?? {}).effectiveUntil));
});

costRouter.get('/items', async (req, res) => {
  res.json({ items: await costService.listItems(req.context.storeId!) });
});
costRouter.post('/items', allowed, async (req, res) => {
  res.status(201).json(await costService.createItem(req.context.storeId!, req.context.userId ?? null, costItemCreateSchema.parse(req.body)));
});
costRouter.get('/items/:itemKey/history', async (req, res) => {
  const { itemKey } = itemKeyParamsSchema.parse(req.params);
  res.json({ versions: await costService.itemHistory(req.context.storeId!, itemKey) });
});
costRouter.put('/items/:itemKey', allowed, async (req, res) => {
  const { itemKey } = itemKeyParamsSchema.parse(req.params);
  res.json(await costService.newItemVersion(req.context.storeId!, req.context.userId ?? null, itemKey, costItemVersionSchema.parse(req.body)));
});
costRouter.post('/items/:itemKey/end', allowed, async (req, res) => {
  const { itemKey } = itemKeyParamsSchema.parse(req.params);
  res.json(await costService.endItem(req.context.storeId!, itemKey, endSchema.parse(req.body ?? {}).effectiveUntil));
});

costRouter.get('/coverage', async (req, res) => {
  res.json(await costService.coverage(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query)));
});
costRouter.get('/orders/:orderId', async (req, res) => {
  const { orderId } = orderParamsSchema.parse(req.params);
  res.json(await costService.orderCosts(req.context.storeId!, orderId));
});

// Shipping cost source of truth (04.2).
costRouter.get('/shipping/setting', async (req, res) => {
  res.json(await shippingCostService.getSetting(req.context.storeId!));
});
costRouter.put('/shipping/setting', allowed, async (req, res) => {
  res.json(await shippingCostService.setSetting(req.context.storeId!, req.context.userId ?? null, shippingSettingInputSchema.parse(req.body)));
});
costRouter.get('/shipping/summary', async (req, res) => {
  res.json(await shippingCostService.summary(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query)));
});
costRouter.get('/shipping/orders/:orderId', async (req, res) => {
  const { orderId } = orderParamsSchema.parse(req.params);
  res.json(await shippingCostService.orderShipping(req.context.storeId!, orderId));
});
// Payment fees (04.3). Actual Shopify Payments fees and merchant rules for other gateways.
costRouter.get('/payment-fees/rules', async (req, res) => {
  res.json({ rules: await paymentFeeService.listRules(req.context.storeId!) });
});
costRouter.put('/payment-fees/rules', allowed, async (req, res) => {
  res.json(await paymentFeeService.setRule(req.context.storeId!, req.context.userId ?? null, feeRuleInputSchema.parse(req.body)));
});
costRouter.get('/payment-fees/rules/:gatewayKey/history', async (req, res) => {
  const { gatewayKey } = gatewayKeyParamsSchema.parse(req.params);
  res.json({ versions: await paymentFeeService.ruleHistory(req.context.storeId!, gatewayKey) });
});
costRouter.post('/payment-fees/rules/:gatewayKey/end', allowed, async (req, res) => {
  const { gatewayKey } = gatewayKeyParamsSchema.parse(req.params);
  res.json(await paymentFeeService.endRule(req.context.storeId!, gatewayKey, feeRuleEndSchema.parse(req.body ?? {}).effectiveUntil));
});
costRouter.get('/payment-fees/gateways', async (req, res) => {
  res.json(await paymentFeeService.gateways(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query)));
});
costRouter.get('/payment-fees/summary', async (req, res) => {
  res.json(await paymentFeeService.summary(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query)));
});
costRouter.get('/payment-fees/orders/:orderId', async (req, res) => {
  const { orderId } = orderParamsSchema.parse(req.params);
  res.json(await paymentFeeService.orderFees(req.context.storeId!, orderId));
});
