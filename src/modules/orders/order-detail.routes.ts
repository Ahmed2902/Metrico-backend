import { Router } from 'express';
import { z } from 'zod';

import { demoDataMiddleware } from '../demo/index.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { cancelledBeforeShippingService, cancelledQuerySchema } from './cancelled-before-shipping.service.js';
import { needsAttentionService } from './needs-attention.service.js';
import { refusalRiskService } from './refusal-risk.service.js';
import { orderDetailService } from './order-detail.service.js';

// Mounted under /v1/stores/:storeId/orders.
export const orderDetailRouter = Router({ mergeParams: true });
orderDetailRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

// Orders cancelled before shipping, by reason (AHM-308). Counts only, no order or customer data.
orderDetailRouter.get('/cancelled', async (req, res) => {
  res.json(await cancelledBeforeShippingService.read(req.context.storeId!, cancelledQuerySchema.parse(req.query)));
});

// Home's "Needs attention": orders waiting too long, with order numbers only (AHM-314).
orderDetailRouter.get('/needs-attention', async (req, res) => {
  res.json(await needsAttentionService.read(req.context.storeId!));
});

// Open cash-on-delivery orders whose buyer refused parcels before (AHM-302). Order numbers and counts only, no buyer data.
orderDetailRouter.get('/refusal-risk', async (req, res) => {
  res.json(await refusalRiskService.read(req.context.storeId!));
});

orderDetailRouter.get('/:orderId/detail', async (req, res) => {
  const { orderId } = z.object({ orderId: z.string().uuid() }).parse(req.params);
  res.json(await orderDetailService.read(req.context.storeId!, orderId));
});
