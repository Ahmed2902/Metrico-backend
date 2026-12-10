import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import { storeParamsSchema } from '../modules/stores/store.schema.js';
import { can, type Capability } from '../modules/stores/capabilities.js';

export const requireStoreMembership: RequestHandler = (req, _res, next) => {
  if (!req.context.userId) {
    throw new AppError('Authentication context missing', 500, 'AUTH_CONTEXT_MISSING');
  }

  const { storeId } = storeParamsSchema.parse(req.params);
  const membership = req.context.storeAccess?.find((entry) => entry.storeId === storeId);
  if (!membership) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');

  req.context.storeId = storeId;
  req.context.role = membership.role;

  // A Viewer reads. A write that no capability allows them is refused here, so a route that forgot to ask for a capability
  // can never let a Viewer change something. The few writes a Viewer may make are listed in VIEWER_MAY_WRITE.
  if (membership.role === 'VIEWER' && !SAFE_METHODS.has(req.method) && !VIEWER_MAY_WRITE.test(req.originalUrl.split('?')[0] ?? '')) {
    throw new AppError('Your role can view this store but not change it', 403, 'FORBIDDEN');
  }
  next();
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Personal saved views, and revoking one's own AI connection (the service refuses anyone else's). */
const VIEWER_MAY_WRITE = /^\/v1\/stores\/[^/]+\/(saved-views|ai-connections)(\/|$)/;

/** Allows the request only when the person's role on this store has the capability (see modules/stores/capabilities.ts). */
export function requireCapability(capability: Capability): RequestHandler {
  return (req, _res, next) => {
    const role = req.context.role;
    if (!role) {
      throw new AppError('Store membership context missing', 500, 'STORE_CONTEXT_MISSING');
    }
    if (!can(role, capability)) {
      throw new AppError('Insufficient store permissions', 403, 'FORBIDDEN', { capability });
    }
    next();
  };
}
