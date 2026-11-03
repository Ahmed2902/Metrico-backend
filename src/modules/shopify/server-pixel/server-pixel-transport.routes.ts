import express, { Router, type ErrorRequestHandler } from 'express';
import { createHash } from 'node:crypto';
import { AppError } from '../../../errors/app-error.js';
import { rateLimit } from '../../../middleware/rate-limit.middleware.js';
import { verifyServerPixelPushToken } from './server-pixel-pubsub.auth.js';
import {
  checkServerPixelInstallation,
  requireServerPixelBinding,
  serverPixelAudience,
  validateServerPixelEnvelope,
} from './server-pixel-transport.service.js';
import type { ServerPixelBinding } from './server-pixel.config.js';

export const serverPixelTransportRouter = Router();
serverPixelTransportRouter.all('/:storeId', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.locals.serverPixelBinding = requireServerPixelBinding(
    typeof req.params.storeId === 'string' ? req.params.storeId : '',
  );
  next();
});
serverPixelTransportRouter.post(
  '/:storeId',
  rateLimit({
    name: 'server-pixel-push-source',
    max: 600,
    windowMs: 60_000,
    key: (req) =>
      createHash('sha256')
        .update(req.ip || req.socket.remoteAddress || 'unknown')
        .digest('hex'),
  }),
  async (req, res, next) => {
    const binding = res.locals.serverPixelBinding as ServerPixelBinding;
    await verifyServerPixelPushToken(
      req.get('authorization'),
      binding,
      serverPixelAudience(binding.storeId),
    );
    next();
  },
  rateLimit({
    name: 'server-pixel-push',
    max: 300,
    windowMs: 60_000,
    key: (req) => String(req.params.storeId),
  }),
  (req, _res, next) => {
    if (!req.is('application/json'))
      throw new AppError('JSON push envelope required', 415, 'SERVER_PIXEL_ENVELOPE_INVALID');
    next();
  },
  express.json({ limit: '256kb', inflate: false }),
  async (req, res) => {
    const binding = res.locals.serverPixelBinding as ServerPixelBinding;
    validateServerPixelEnvelope(req.body, binding);
    await checkServerPixelInstallation(binding);
    // Pub/Sub retains/retries non-2xx responses. Never ACK unprocessed events.
    // Replace this rejection only alongside an approved event/consent contract,
    // transactional inbox/deduplication and the permission-checked delivery path.
    throw new AppError(
      'Verified server event and consent contract required',
      503,
      'SERVER_PIXEL_EVENT_CONTRACT_UNAVAILABLE',
    );
  },
);
// Unsupported methods/paths must not fall through into the global JSON parser.
serverPixelTransportRouter.use((_req, _res, next) =>
  next(new AppError('Not found', 404, 'NOT_FOUND')),
);
const sanitizeParseErrors: ErrorRequestHandler = (error, _req, _res, next) => {
  if (error instanceof AppError) return next(error);
  if (error?.type === 'entity.too.large')
    return next(new AppError('Push envelope is too large', 413, 'SERVER_PIXEL_ENVELOPE_TOO_LARGE'));
  if (
    error?.type === 'entity.parse.failed' ||
    error?.type === 'encoding.unsupported' ||
    error?.type === 'charset.unsupported'
  )
    return next(new AppError('Push envelope is invalid', 400, 'SERVER_PIXEL_ENVELOPE_INVALID'));
  // No raw body or provider exception can reach request/error logging.
  next(
    new AppError(
      'Server pixel transport is temporarily unavailable',
      503,
      'SERVER_PIXEL_TRANSPORT_UNAVAILABLE',
    ),
  );
};
serverPixelTransportRouter.use(sanitizeParseErrors);
