import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { memoryCreateSchema, memoryListSchema, memoryUpdateSchema, MEMORY_KINDS } from './memory.schema.js';
import { memoryService } from './memory.service.js';

const idParam = z.object({ memoryId: z.string().uuid() });
const listQuery = z.object({
  kind: z.enum(MEMORY_KINDS).optional(),
  query: z.string().trim().min(1).max(200).optional(),
  includeArchived: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// Mounted under /v1/stores/:storeId/memory. Reading is open to members who may see money (a memory can mention figures); writing
// follows who may change Brain settings, so the page and a connected AI never reach further than the owner or an admin.
export const memoryRouter = Router({ mergeParams: true });
memoryRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, requireCapability('viewMoney'), demoDataMiddleware);

memoryRouter.get('/', async (req, res) => {
  res.json(await memoryService.list(req.context.storeId!, memoryListSchema.parse(listQuery.parse(req.query))));
});
memoryRouter.post('/', requireCapability('editSettings'), async (req, res) => {
  res.status(201).json(await memoryService.create(req.context.storeId!, memoryCreateSchema.parse(req.body), { source: 'USER', userId: req.context.userId! }));
});
memoryRouter.patch('/:memoryId', requireCapability('editSettings'), async (req, res) => {
  res.json(
    await memoryService.update(req.context.storeId!, idParam.parse(req.params).memoryId, memoryUpdateSchema.parse(req.body), { source: 'USER', userId: req.context.userId! }),
  );
});
memoryRouter.delete('/:memoryId', requireCapability('editSettings'), async (req, res) => {
  res.json(await memoryService.remove(req.context.storeId!, idParam.parse(req.params).memoryId));
});
