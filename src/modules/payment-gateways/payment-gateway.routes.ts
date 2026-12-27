import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { demoDataMiddleware } from '../demo/index.js';
import { isGatewayProvider, paymentGatewayService } from './payment-gateway.service.js';

const connectBody = z.object({ secret: z.string().trim().min(8).max(512) }).strict();
const apiKeyBody = z.object({ apiKey: z.string().trim().min(8).max(4096).nullable() }).strict();
const connectLimit = rateLimit({
  name: 'payment-gateway-connect',
  max: 10,
  windowMs: 60 * 60_000,
  key: (req) => `${req.context.storeId}:${req.context.userId}`,
});

function providerOf(req: Request) {
  const value = String(req.params.provider ?? '').toUpperCase();
  if (!isGatewayProvider(value)) throw new AppError('Unknown payment gateway', 404, 'GATEWAY_NOT_FOUND');
  return value;
}

// Public, mounted under /v1/integrations/payment-gateways. Authenticated by the path token plus the gateway's
// signature. No rate limit on purpose: the limiter fails closed (503) when Redis is down, which would drop events.
export const paymentGatewayRouter = Router();
paymentGatewayRouter.post('/webhooks/:token', async (req: Request, res: Response) => {
  res.status(200).json(
    await paymentGatewayService.receive({
      token: String(req.params.token ?? ''),
      body: req.body,
      query: req.query as Record<string, unknown>,
      headers: req.headers,
    }),
  );
});

// Mounted under /v1/stores/:storeId/integrations/payment-gateways.
export const paymentGatewayStoreRouter = Router({ mergeParams: true });
const allowed = requireCapability('manageConnections');
paymentGatewayStoreRouter.use(requireAuth, requireStoreMembership);
paymentGatewayStoreRouter.get('/', demoDataMiddleware, async (req, res) => {
  res.status(200).json(await paymentGatewayService.status(req.context.storeId!));
});
paymentGatewayStoreRouter.post('/:provider/connect', allowed, connectLimit, async (req, res) => {
  const { secret } = connectBody.parse(req.body);
  res.status(201).json(await paymentGatewayService.connect(req.context.storeId!, providerOf(req), secret));
});
paymentGatewayStoreRouter.put('/:provider/api-key', allowed, connectLimit, async (req, res) => {
  const { apiKey } = apiKeyBody.parse(req.body);
  res.status(200).json(await paymentGatewayService.setApiKey(req.context.storeId!, providerOf(req), apiKey));
});
paymentGatewayStoreRouter.post('/:provider/disconnect', allowed, async (req, res) => {
  res.status(200).json(await paymentGatewayService.disconnect(req.context.storeId!, providerOf(req)));
});
