import { Router, type RequestHandler } from 'express';

import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireRole, requireStoreMembership } from '../../middleware/store.middleware.js';
import { metaBetaAccessController } from './meta-beta-access.controller.js';
import { isPlatformOperator, parseOperatorIds } from './meta-beta-access.policy.js';

/**
 * Platform operators are listed by user ID in server configuration. A merchant's workspace role never
 * grants this, and an empty list means nobody is an operator. Non-operators get a 404, not a 403.
 */
export const requirePlatformOperator: RequestHandler = (req, _res, next) => {
  if (!isPlatformOperator(req.context.userId, parseOperatorIds(env.PLATFORM_OPERATOR_USER_IDS))) {
    throw new AppError('Not found', 404, 'NOT_FOUND');
  }
  next();
};

const ownerOrAdmin = requireRole('OWNER', 'ADMIN');
const submitLimit = rateLimit({
  name: 'meta-beta-submit',
  max: 5,
  windowMs: 60 * 60_000,
  key: (req) => `${req.context.storeId}:${req.context.userId}`,
});

// Mounted under /v1/stores/:storeId/integrations/meta/beta-access.
export const metaBetaAccessStoreRouter = Router({ mergeParams: true });
metaBetaAccessStoreRouter.use(requireAuth, requireStoreMembership);
metaBetaAccessStoreRouter.get('/', metaBetaAccessController.get);
metaBetaAccessStoreRouter.post('/', ownerOrAdmin, submitLimit, metaBetaAccessController.submit);
metaBetaAccessStoreRouter.post('/withdraw', ownerOrAdmin, metaBetaAccessController.withdraw);

// Mounted under /v1/operator/meta-beta-access.
export const metaBetaAccessOperatorRouter = Router();
metaBetaAccessOperatorRouter.use(requireAuth, requirePlatformOperator);
metaBetaAccessOperatorRouter.get('/', metaBetaAccessController.operatorList);
metaBetaAccessOperatorRouter.patch('/:requestId', metaBetaAccessController.operatorSetStatus);
