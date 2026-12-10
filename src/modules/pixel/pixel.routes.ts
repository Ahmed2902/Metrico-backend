import { demoDataMiddleware } from '../demo/index.js';
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import {
  requireActiveSubscription,
  requireBillingEntitlement,
} from '../billing/index.js';
import { orderAttributionController } from './attribution/order-attribution.controller.js';
import { pixelAttributionController } from './attribution/pixel-attribution.controller.js';
import { pixelBehaviorController } from './behavior/pixel-behavior.controller.js';
import { pixelEntityDetailController } from './behavior/pixel-entity-detail.controller.js';
import { pixelJourneyController } from './journey/pixel-journey.controller.js';
import { pixelHealthController } from './health/pixel-health.controller.js';
import { pixelController, parseCollectorBody } from './pixel.controller.js';
import { authorizeCartRecovery, cartRecoverySchema } from '../conversion-delivery/index.js';

export const pixelPublicRouter = Router();
pixelPublicRouter.post('/events', pixelController.ingest);
pixelPublicRouter.post('/events/browser', pixelController.browserSignals);
pixelPublicRouter.post('/events/cart', async (req, res) => {
  res.json(await authorizeCartRecovery(cartRecoverySchema.parse(parseCollectorBody(req.body))));
});

export const pixelStoreRouter = Router({ mergeParams: true });
pixelStoreRouter.use(requireAuth, requireStoreMembership);

// Installation/operational status stays visible for recovery even after a subscription expires.
pixelStoreRouter.get('/status', pixelController.status);
pixelStoreRouter.post('/disconnect', requireCapability('manageConnections'), pixelController.disconnect);
pixelStoreRouter.get('/health', requireCapability('manageConnections'), pixelHealthController.read);

pixelStoreRouter.use(requireActiveSubscription, demoDataMiddleware);

// Essentials includes the raw per-session evidence browser and individual session inspection.
pixelStoreRouter.get('/sessions', pixelJourneyController.sessions);
pixelStoreRouter.get('/sessions/:sessionId', pixelJourneyController.session);
// Pro connects those sessions into a pseudonymous multi-session visitor journey.
pixelStoreRouter.get(
  '/journeys/:anonymousVisitorId',
  requireBillingEntitlement('VISITOR_JOURNEYS'),
  pixelJourneyController.visitorJourney,
);

// Why one order was attributed the way it was: the first-party touches, the model, and every earlier version.
// It lists a visitor's touches across sessions, so it sits behind the same plan feature as visitor journeys.
pixelStoreRouter.get(
  '/orders/:orderId/attribution',
  requireBillingEntitlement('VISITOR_JOURNEYS'),
  orderAttributionController.read,
);

pixelStoreRouter.get('/analytics/overview', pixelBehaviorController.overview);
pixelStoreRouter.get('/analytics/devices', pixelBehaviorController.devices);
pixelStoreRouter.get('/analytics/products/batch', pixelEntityDetailController.productBatch);
pixelStoreRouter.get(
  '/analytics/products/:productId/sources',
  pixelEntityDetailController.productSources,
);
pixelStoreRouter.get('/analytics/products/:productId', pixelEntityDetailController.product);
pixelStoreRouter.get('/analytics/products', pixelBehaviorController.products);
pixelStoreRouter.get('/analytics/collections/batch', pixelEntityDetailController.collectionBatch);
pixelStoreRouter.get(
  '/analytics/collections/:collectionId/sources',
  pixelEntityDetailController.collectionSources,
);
pixelStoreRouter.get(
  '/analytics/collections/:collectionId',
  pixelEntityDetailController.collection,
);
pixelStoreRouter.get('/analytics/collections', pixelBehaviorController.collections);
pixelStoreRouter.get('/analytics/landing-pages', pixelBehaviorController.landingPages);
pixelStoreRouter.get('/attribution/sources', pixelAttributionController.sources);
pixelStoreRouter.get('/attribution/meta-ads', pixelAttributionController.metaAds);
pixelStoreRouter.get(
  '/attribution/paths',
  requireBillingEntitlement('ADVANCED_ATTRIBUTION'),
  pixelAttributionController.paths,
);
pixelStoreRouter.get(
  '/attribution/mapping-evidence',
  requireBillingEntitlement('ADVANCED_ATTRIBUTION'),
  pixelAttributionController.mappingEvidence,
);

pixelStoreRouter.post('/install', requireCapability('manageConnections'), pixelController.install);
pixelStoreRouter.post(
  '/debug/validate',
  requireCapability('manageConnections'),
  pixelController.debugValidate,
);
