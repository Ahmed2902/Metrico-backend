import type { RequestHandler } from 'express';
// The router enforces authentication, tenant binding and active subscription.
// Published tools are read-only commerce; no selected-channel gate remains.
export const requireMcpToolEntitlement: RequestHandler = (_req, _res, next) => next();
