import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../../middleware/store.middleware.js';
import type { ConnectionActor } from './connection.js';
import { connectionService } from './connection.service.js';

const actorOf = (req: { context: { userId?: string | null; role?: string | null } }): ConnectionActor => ({
  userId: req.context.userId!,
  role: (req.context.role ?? 'MEMBER') as ConnectionActor['role'],
});
const idParam = z.object({ connectionId: z.string().min(8).max(1024) });

// Mounted under /v1/stores/:storeId/ai-connections. Revoking is a security action, so it is never blocked by the plan.
export const aiConnectionsRouter = Router({ mergeParams: true });
aiConnectionsRouter.use(requireAuth, requireStoreMembership);

aiConnectionsRouter.get('/', async (req, res) => {
  res.json(await connectionService.overview(req.context.storeId!, actorOf(req)));
});
aiConnectionsRouter.delete('/:connectionId', async (req, res) => {
  res.json(await connectionService.revoke(req.context.storeId!, actorOf(req), idParam.parse(req.params).connectionId));
});
