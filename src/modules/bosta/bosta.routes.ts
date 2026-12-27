import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { demoDataMiddleware } from '../demo/index.js';
import { bostaConnectionController } from './connection/bosta-connection.controller.js';
import { bostaWebhookController } from './webhook/bosta-webhook.controller.js';

const allowed = requireCapability('manageConnections');
const connectLimit = rateLimit({
  name: 'bosta-connect',
  max: 10,
  windowMs: 60 * 60_000,
  key: (req) => `${req.context.storeId}:${req.context.userId}`,
});
const syncLimit = rateLimit({
  name: 'bosta-sync',
  max: 6,
  windowMs: 60 * 60_000,
  key: (req) => `${req.context.storeId}`,
});

// Public, mounted under /v1/integrations/bosta. Authenticated by the path token plus a shared-secret header.
// No rate limit on purpose: the limiter fails closed (503) when Redis is down, which would drop shipment updates.
export const bostaRouter = Router();
bostaRouter.post('/webhooks/:token', bostaWebhookController.receive);

// Mounted under /v1/stores/:storeId/integrations/bosta.
export const bostaStoreRouter = Router({ mergeParams: true });
bostaStoreRouter.use(requireAuth, requireStoreMembership);
bostaStoreRouter.get('/status', demoDataMiddleware, bostaConnectionController.status);
bostaStoreRouter.post('/connect', allowed, connectLimit, bostaConnectionController.connect);
bostaStoreRouter.post('/webhook/rotate', allowed, connectLimit, bostaConnectionController.rotateWebhook);
bostaStoreRouter.post('/sync', allowed, syncLimit, bostaConnectionController.sync);
bostaStoreRouter.post('/history-import', allowed, syncLimit, bostaConnectionController.historyImport);
bostaStoreRouter.put('/fees', requireCapability('editCosts'), bostaConnectionController.fees);
// Disconnect stays available whatever the flag or role of the plan, like the other integrations.
bostaStoreRouter.post('/disconnect', allowed, bostaConnectionController.disconnect);
