import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { demoDataMiddleware } from '../demo/index.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { courierHealthService } from './courier-health.service.js';
import { lostStuckService } from './lost-stuck.service.js';
import { returnsQuerySchema, returnsService } from './returns.service.js';
import { rightNowService } from './right-now.service.js';
import { shipmentDetailService } from './shipment-detail.service.js';
import { shipmentLinkService } from './shipment-link.service.js';
import { shipmentSuggestionService } from './shipment-suggestion.service.js';

const allowed = requireCapability('manageConnections');
const writeLimit = rateLimit({ name: 'shipment-link', max: 120, windowMs: 60 * 60_000, key: (req) => `${req.context.storeId}:${req.context.userId}` });
const reason = z.string().trim().min(3, 'Say why, in a few words').max(500);
const choice = z.object({ shipmentId: z.string().uuid(), orderId: z.string().uuid() }).strict();
/** One order for each shipment and one shipment for each order: a second parcel of an order is linked on its own, with a reason. */
const confirmBody = z.object({
  items: z.array(choice).min(1).max(100)
    .refine((items) => new Set(items.map((i) => i.shipmentId)).size === items.length && new Set(items.map((i) => i.orderId)).size === items.length, 'Choose one order for each shipment'),
}).strict();
const refuseBody = z.object({ items: z.array(choice).min(1).max(100) }).strict();
const idParam = z.object({ shipmentId: z.string().uuid() });

// Mounted under /v1/stores/:storeId/shipments.
export const shipmentRouter = Router({ mergeParams: true });
shipmentRouter.use(requireAuth, requireStoreMembership, demoDataMiddleware);

shipmentRouter.get('/health', async (req, res) => {
  res.json(await courierHealthService.read(req.context.storeId!));
});
shipmentRouter.get('/lost-stuck', async (req, res) => {
  const query = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
  res.json(await lostStuckService.read(req.context.storeId!, query.page, query.limit));
});
shipmentRouter.get('/returns', async (req, res) => {
  res.json(await returnsService.read(req.context.storeId!, returnsQuerySchema.parse(req.query)));
});
shipmentRouter.get('/right-now', async (req, res) => {
  res.json(await rightNowService.read(req.context.storeId!));
});
shipmentRouter.get('/unmatched', async (req, res) => {
  const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().uuid().optional() }).parse(req.query);
  res.json(await shipmentLinkService.unmatched(req.context.storeId!, query.limit, query.cursor));
});
shipmentRouter.get('/orders/:orderId', async (req, res) => {
  const { orderId } = z.object({ orderId: z.string().uuid() }).parse(req.params);
  res.json(await shipmentLinkService.orderShipments(req.context.storeId!, orderId));
});
shipmentRouter.get('/:shipmentId', async (req, res) => {
  const { shipmentId } = idParam.parse(req.params);
  res.json(await shipmentDetailService.read(req.context.storeId!, shipmentId));
});
shipmentRouter.get('/:shipmentId/links', async (req, res) => {
  const { shipmentId } = idParam.parse(req.params);
  res.json({ items: await shipmentLinkService.history(req.context.storeId!, shipmentId) });
});
shipmentRouter.post('/suggestions/confirm', allowed, writeLimit, async (req, res) => {
  res.json({ items: await shipmentSuggestionService.confirm(req.context.storeId!, confirmBody.parse(req.body).items, req.context.userId!) });
});
shipmentRouter.post('/suggestions/refuse', allowed, writeLimit, async (req, res) => {
  res.json({ items: await shipmentSuggestionService.refuse(req.context.storeId!, refuseBody.parse(req.body).items, req.context.userId!) });
});
shipmentRouter.post('/:shipmentId/link', allowed, writeLimit, async (req, res) => {
  const { shipmentId } = idParam.parse(req.params);
  const body = z.object({ orderId: z.string().uuid(), reason }).strict().parse(req.body);
  res.json(await shipmentLinkService.link(req.context.storeId!, shipmentId, body.orderId, req.context.userId!, body.reason));
});
shipmentRouter.post('/:shipmentId/unlink', allowed, writeLimit, async (req, res) => {
  const { shipmentId } = idParam.parse(req.params);
  const body = z.object({ reason }).strict().parse(req.body);
  res.json(await shipmentLinkService.unlink(req.context.storeId!, shipmentId, req.context.userId!, body.reason));
});
