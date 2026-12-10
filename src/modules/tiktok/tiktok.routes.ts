import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import {
  requireAdProviderEntitlement,
  requireBillingEntitlement,
} from '../billing/index.js';
import { tiktokMappingController } from './mapping/tiktok-mapping.controller.js';
import { tiktokController } from './tiktok.controller.js';
import { tiktokWebhookController } from './webhook/tiktok-webhook.controller.js';

import { tiktokTrackingController } from './tracking/tiktok-tracking.controller.js';

const allowed = requireCapability('manageConnections');

export const tiktokRouter = Router();
tiktokRouter.get('/callback', tiktokController.completeInstall);
tiktokRouter.post('/webhooks', tiktokWebhookController.receive);

export const tiktokStoreRouter = Router({ mergeParams: true });
tiktokStoreRouter.use(requireAuth, requireStoreMembership);

// Status remains readable after access expires or when Essentials selected Meta.
tiktokStoreRouter.get('/status', tiktokController.status);
// Disconnect stays available when paid access expires.
tiktokStoreRouter.post('/disconnect', allowed, tiktokController.disconnect);
// Every other TikTok read/write is paid-provider access and must respect the selected channel.
tiktokStoreRouter.use(requireAdProviderEntitlement('TIKTOK'));
// Campaign, ad group, insight and mapping reads are open to every plan; ad-level reads are Pro.
tiktokStoreRouter.use(['/ads'], requireBillingEntitlement('PRODUCT_ADS'));

tiktokStoreRouter.get('/tracking/manual', allowed, tiktokTrackingController.manual);
tiktokStoreRouter.get('/tracking', allowed, tiktokTrackingController.audit);
tiktokStoreRouter.post('/tracking/apply', allowed, tiktokTrackingController.apply);

tiktokStoreRouter.get('/assets', allowed, tiktokController.assets);
tiktokStoreRouter.get('/campaigns', tiktokController.campaigns);
tiktokStoreRouter.get('/adgroups', tiktokController.adGroups);
tiktokStoreRouter.get('/ads', tiktokController.ads);
tiktokStoreRouter.get('/ads/:adId', tiktokController.ad);
tiktokStoreRouter.get('/catalogs', tiktokController.catalogs);
tiktokStoreRouter.get('/catalogs/:catalogId/items', tiktokController.catalogItems);
tiktokStoreRouter.get('/insights', tiktokController.insights);

tiktokStoreRouter.post('/install', allowed, tiktokController.startInstall);
tiktokStoreRouter.post('/configure', allowed, tiktokController.configure);
tiktokStoreRouter.post('/sync', allowed, tiktokController.sync);
tiktokStoreRouter.post('/catalogs/configure', allowed, tiktokController.configureCatalogs);
tiktokStoreRouter.post('/catalogs/sync', allowed, tiktokController.syncCatalogs);
tiktokStoreRouter.post('/insights/sync', allowed, tiktokController.syncInsights);
tiktokStoreRouter.post('/mappings/resolve', allowed, tiktokMappingController.resolve);
tiktokStoreRouter.put('/mappings/ads/:adId', allowed, tiktokMappingController.replaceAd);
tiktokStoreRouter.put(
  '/mappings/catalog-items/:catalogItemId',
  allowed,
  tiktokMappingController.replaceCatalogItem,
);
