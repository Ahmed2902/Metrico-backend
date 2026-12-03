import type { RequestHandler } from 'express';

import { metaBetaAccessService } from './meta-beta-access.service.js';

/** Fails closed: while the manual beta is on, OAuth starts only for an operator-confirmed request. */
export const requireMetaBetaAccess: RequestHandler = async (req, _res, next) => {
  try {
    await metaBetaAccessService.assertMayStartOAuth(req.context.storeId!);
    next();
  } catch (error) {
    next(error);
  }
};
