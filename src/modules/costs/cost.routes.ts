import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { demoDataMiddleware } from '../demo/index.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { requireActiveSubscription } from '../billing/index.js';
import {
  batchParamsSchema,
  bulkPercentInputSchema,
  cogsOverrideInputSchema,
  cogsOverrideQuerySchema,
  costItemCreateSchema,
  costItemVersionSchema,
  endSchema,
  idParamsSchema,
  itemKeyParamsSchema,
  orderParamsSchema,
  variantCostListQuerySchema,
} from './cost.schema.js';
import { costService } from './cost.service.js';
import { courierFeeCheckService } from './courier-fee-check.service.js';
import { courierOverchargesQuerySchema, courierRateCardInputSchema } from './courier-rate-card.schema.js';
import { courierRateCardService } from './courier-rate-card.service.js';
import { expenseRouter } from './expense.routes.js';
import { shippingSettingInputSchema } from './shipping.schema.js';
import { shippingCostService } from './shipping.service.js';
import { feeRuleEndSchema, feeRuleInputSchema, gatewayKeyParamsSchema } from './payment-fee.schema.js';
import { paymentFeeService } from './payment-fee.service.js';
import { inspectionInputSchema, openReturnsQuerySchema, orderIdParamsSchema, returnCostInputSchema, returnSettingSchema } from './returns.schema.js';
import { returnsService } from './returns.service.js';
import {
  costKeyParamsSchema,
  expenseIdParamsSchema,
  fixedCostChangeSchema,
  fixedCostCreateSchema,
  fixedCostEndSchema,
  oneOffCreateSchema,
} from './operating-cost.schema.js';
import { operatingCostService } from './operating-cost.service.js';
import { stockLossCreateSchema } from './stock-loss.schema.js';
import { stockLossService } from './stock-loss.service.js';

const allowed = requireCapability('editCosts');

// Mounted under /v1/stores/:storeId/costs. Everyone who may see money reads; only those who may edit costs change anything (04.1).
export const costRouter = Router({ mergeParams: true });
costRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware, requireCapability('viewMoney'));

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

// Cost list with an "only missing" filter and a coverage figure, and the bulk "cost as % of price" change with undo (AHM-313).
costRouter.get('/variants', async (req, res) => {
  res.json(await costService.listVariantCosts(req.context.storeId!, variantCostListQuerySchema.parse(req.query)));
});
costRouter.post('/bulk-percent', allowed, async (req, res) => {
  res.json(await costService.applyBulkPercent(req.context.storeId!, req.context.userId ?? null, bulkPercentInputSchema.parse(req.body)));
});
costRouter.post('/bulk-percent/:batchId/undo', allowed, async (req, res) => {
  const { batchId } = batchParamsSchema.parse(req.params);
  res.json(await costService.undoBulkPercent(req.context.storeId!, batchId));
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

// Net revenue, COGS reversals and return loss (04.5). Members read; only owners and admins record an inspection or a cost.
costRouter.get('/returns/products', async (req, res) => {
  res.json(await returnsService.productSummary(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query)));
});
costRouter.get('/returns/setting', async (req, res) => {
  res.json(await returnsService.returnSetting(req.context.storeId!));
});
costRouter.put('/returns/setting', requireCapability('editCosts'), async (req, res) => {
  const { backInStockUnlessLost } = returnSettingSchema.parse(req.body);
  res.json(await returnsService.setReturnSetting(req.context.storeId!, req.context.userId ?? null, backInStockUnlessLost));
});
costRouter.get('/returns/open', async (req, res) => {
  res.json(await returnsService.openReturns(req.context.storeId!, openReturnsQuerySchema.parse(req.query)));
});
costRouter.get('/returns/orders/:orderId', async (req, res) => {
  const { orderId } = orderIdParamsSchema.parse(req.params);
  res.json(await returnsService.orderReturn(req.context.storeId!, orderId));
});
costRouter.put('/returns/orders/:orderId/inspection', requireCapability('editCosts'), async (req, res) => {
  const { orderId } = orderIdParamsSchema.parse(req.params);
  res.json(await returnsService.setInspection(req.context.storeId!, req.context.userId ?? null, orderId, inspectionInputSchema.parse(req.body)));
});
costRouter.post('/returns/orders/:orderId/costs', requireCapability('editCosts'), async (req, res) => {
  const { orderId } = orderIdParamsSchema.parse(req.params);
  const result = await returnsService.addCost(req.context.storeId!, req.context.userId ?? null, orderId, returnCostInputSchema.parse(req.body));
  res.status(result.created ? 201 : 200).json(result);
});

// Shipping cost source of truth (04.2).
costRouter.get('/shipping/setting', async (req, res) => {
  res.json(await shippingCostService.getSetting(req.context.storeId!));
});
costRouter.put('/shipping/setting', allowed, async (req, res) => {
  res.json(await shippingCostService.setSetting(req.context.storeId!, req.context.userId ?? null, shippingSettingInputSchema.parse(req.body)));
});
// Expected courier fees, and the charges above them (AHM-275).
costRouter.get('/shipping/rate-card', async (req, res) => {
  res.json(await courierRateCardService.get(req.context.storeId!));
});
costRouter.put('/shipping/rate-card', allowed, async (req, res) => {
  res.json(await courierRateCardService.set(req.context.storeId!, req.context.userId ?? null, courierRateCardInputSchema.parse(req.body)));
});
costRouter.get('/shipping/overcharges', async (req, res) => {
  res.json(await courierFeeCheckService.read(req.context.storeId!, courierOverchargesQuerySchema.parse(req.query)));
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

// Fixed monthly costs and one-off expenses (04.4).
costRouter.get('/fixed', async (req, res) => {
  res.json({ costs: await operatingCostService.listFixed(req.context.storeId!) });
});
costRouter.post('/fixed', requireCapability('editCosts'), async (req, res) => {
  res.status(201).json(await operatingCostService.createFixed(req.context.storeId!, req.context.userId ?? null, fixedCostCreateSchema.parse(req.body)));
});
costRouter.get('/fixed/:costKey/history', async (req, res) => {
  const { costKey } = costKeyParamsSchema.parse(req.params);
  res.json({ versions: await operatingCostService.fixedHistory(req.context.storeId!, costKey) });
});
costRouter.put('/fixed/:costKey', requireCapability('editCosts'), async (req, res) => {
  const { costKey } = costKeyParamsSchema.parse(req.params);
  res.json(await operatingCostService.changeFixed(req.context.storeId!, req.context.userId ?? null, costKey, fixedCostChangeSchema.parse(req.body)));
});
costRouter.post('/fixed/:costKey/end', requireCapability('editCosts'), async (req, res) => {
  const { costKey } = costKeyParamsSchema.parse(req.params);
  res.json(await operatingCostService.endFixed(req.context.storeId!, costKey, fixedCostEndSchema.parse(req.body).lastMonth));
});
costRouter.get('/one-offs', async (req, res) => {
  res.json(await operatingCostService.listOneOffs(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query)));
});
costRouter.post('/one-offs', requireCapability('editCosts'), async (req, res) => {
  res.status(201).json(await operatingCostService.createOneOff(req.context.storeId!, req.context.userId ?? null, oneOffCreateSchema.parse(req.body)));
});
costRouter.delete('/one-offs/:id', requireCapability('editCosts'), async (req, res) => {
  const { id } = expenseIdParamsSchema.parse(req.params);
  res.json(await operatingCostService.voidOneOff(req.context.storeId!, req.context.userId ?? null, id));
});
// Lost or damaged stock (docs/STOCK_LOSSES.md).
costRouter.get('/stock-losses', async (req, res) => {
  res.json(await stockLossService.list(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query)));
});
costRouter.post('/stock-losses', allowed, async (req, res) => {
  res.status(201).json(await stockLossService.create(req.context.storeId!, req.context.userId ?? null, stockLossCreateSchema.parse(req.body)));
});
costRouter.delete('/stock-losses/:id', allowed, async (req, res) => {
  res.json(await stockLossService.remove(req.context.storeId!, req.context.userId ?? null, idParamsSchema.parse(req.params).id));
});
costRouter.get('/operating', async (req, res) => {
  res.json(await operatingCostService.operating(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query)));
});

// Every payment the business makes, once or repeating (AHM-324). Answers 404 while the store flag `expenses` is off.
costRouter.use(expenseRouter);
