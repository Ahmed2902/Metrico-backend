import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { areaSchema, nameSchema, paramsSchema, visibilitySchema, type ViewActor } from './saved-view.js';
import { savedViewService } from './saved-view.service.js';

const idParam = z.object({ viewId: z.string().uuid() });
const createSchema = z.object({ name: nameSchema, area: areaSchema, visibility: visibilitySchema.default('PERSONAL'), params: paramsSchema }).strict();
const updateSchema = z
  .object({ name: nameSchema.optional(), params: paramsSchema.optional(), visibility: visibilitySchema.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const actorOf = (req: { context: { userId?: string | null; role?: string | null } }): ViewActor => ({ userId: req.context.userId!, role: (req.context.role ?? 'MEMBER') as ViewActor['role'] });

// Mounted under /v1/stores/:storeId/saved-views. Every member may save views; see saved-view.ts for who may change what.
export const savedViewRouter = Router({ mergeParams: true });
savedViewRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);

savedViewRouter.get('/', async (req, res) => {
  const { area } = z.object({ area: areaSchema.optional() }).parse(req.query);
  res.json(await savedViewService.list(req.context.storeId!, actorOf(req), area));
});
savedViewRouter.post('/', async (req, res) => {
  res.status(201).json(await savedViewService.create(req.context.storeId!, actorOf(req), createSchema.parse(req.body)));
});
savedViewRouter.get('/:viewId', async (req, res) => {
  res.json(await savedViewService.get(req.context.storeId!, actorOf(req), idParam.parse(req.params).viewId));
});
savedViewRouter.patch('/:viewId', async (req, res) => {
  res.json(await savedViewService.update(req.context.storeId!, actorOf(req), idParam.parse(req.params).viewId, updateSchema.parse(req.body)));
});
savedViewRouter.delete('/:viewId', async (req, res) => {
  res.json(await savedViewService.remove(req.context.storeId!, actorOf(req), idParam.parse(req.params).viewId));
});
