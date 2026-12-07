import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { metaBetaAccessController } from './meta-beta-access.controller.js';

const allowed = requireCapability('manageConnections');
const submitLimit = rateLimit({
  name: 'meta-beta-submit',
  max: 5,
  windowMs: 60 * 60_000,
  key: (req) => `${req.context.storeId}:${req.context.userId}`,
});

// Mounted under /v1/stores/:storeId/integrations/meta/beta-access.
// The owner approves by changing `status` in the database; there is no operator API.
export const metaBetaAccessStoreRouter = Router({ mergeParams: true });
metaBetaAccessStoreRouter.use(requireAuth, requireStoreMembership);
metaBetaAccessStoreRouter.get('/', metaBetaAccessController.get);
metaBetaAccessStoreRouter.post('/', allowed, submitLimit, metaBetaAccessController.submit);
