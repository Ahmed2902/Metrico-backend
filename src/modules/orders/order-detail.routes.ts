import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { needsAttentionService } from './needs-attention.service.js';
import { orderDetailService } from './order-detail.service.js';

// Mounted under /v1/stores/:storeId/orders.
export const orderDetailRouter = Router({ mergeParams: true });
orderDetailRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);

// Home's "Needs attention": orders waiting too long, with order numbers only (AHM-314).
orderDetailRouter.get('/needs-attention', async (req, res) => {
  res.json(await needsAttentionService.read(req.context.storeId!));
});

orderDetailRouter.get('/:orderId/detail', async (req, res) => {
  const { orderId } = z.object({ orderId: z.string().uuid() }).parse(req.params);
  res.json(await orderDetailService.read(req.context.storeId!, orderId));
});
