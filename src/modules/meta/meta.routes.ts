import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import {
  requireAdProviderEntitlement,
  requireBillingEntitlement,
} from '../billing/index.js';
import { metaMappingController } from './mapping/meta-mapping.controller.js';
import { metaController } from './meta.controller.js';
import { metaTrackingController } from './tracking/meta-tracking.controller.js';

const allowed = requireCapability('manageConnections');

export const metaRouter = Router();
metaRouter.get('/callback', metaController.completeInstall);

export const metaStoreRouter = Router({ mergeParams: true });
metaStoreRouter.use(requireAuth, requireStoreMembership);

// Keep status readable after a trial expires or when Essentials selected TikTok.
metaStoreRouter.get('/status', metaController.status);
// Disconnect stays available when paid access expires.
metaStoreRouter.post('/disconnect', allowed, metaController.disconnect);
// Every other Meta read/write is paid-provider access and must respect the selected channel.
metaStoreRouter.use(requireAdProviderEntitlement('META'));
// Campaign, ad set, insight and mapping reads are open to every plan; ad-level reads are Pro.
metaStoreRouter.use(['/ads'], requireBillingEntitlement('PRODUCT_ADS'));

metaStoreRouter.get('/assets', allowed, metaController.assets);
metaStoreRouter.get('/ad-accounts', metaController.adAccounts);
metaStoreRouter.get('/campaigns', metaController.campaigns);
metaStoreRouter.get('/adsets', metaController.adSets);
metaStoreRouter.get('/ads', metaController.ads);
metaStoreRouter.get('/ads/:adId', metaController.ad);
metaStoreRouter.get('/catalogs', metaController.catalogs);
metaStoreRouter.get('/catalogs/:catalogId/items', metaController.catalogItems);
metaStoreRouter.get('/insights', metaController.insights);
metaStoreRouter.get('/mappings/summary', metaMappingController.summary);
metaStoreRouter.get('/mappings/ads', metaMappingController.ads);
metaStoreRouter.get('/mappings/ads/:adId', metaMappingController.ad);
metaStoreRouter.get('/mappings/ads/:adId/suggestions', metaMappingController.suggestions);
metaStoreRouter.get('/tracking', allowed, metaTrackingController.audit);
metaStoreRouter.get('/tracking/manual', allowed, metaTrackingController.manualConfiguration);

// Meta itself rejects accounts that are not testers of the beta app, so Connect is always allowed here.
metaStoreRouter.post('/install', allowed, metaController.startInstall);
metaStoreRouter.post('/configure', allowed, metaController.configure);
metaStoreRouter.post('/catalogs/configure', allowed, metaController.configureCatalogs);
metaStoreRouter.post('/sync', allowed, metaController.sync);
metaStoreRouter.post('/catalogs/sync', allowed, metaController.syncCatalogs);
metaStoreRouter.post('/insights/sync', allowed, metaController.syncInsights);
metaStoreRouter.post('/mappings/resolve', allowed, metaMappingController.resolve);
metaStoreRouter.post(
  '/tracking/permission',
  allowed,
  metaTrackingController.permissionUpgrade,
);
metaStoreRouter.post('/tracking/apply', allowed, metaTrackingController.apply);
metaStoreRouter.put('/mappings/ads/:adId', allowed, metaMappingController.replaceAd);
metaStoreRouter.post('/mappings/ads/:adId/confirm', allowed, metaMappingController.confirmAd);
metaStoreRouter.put(
  '/mappings/catalog-items/:itemId',
  allowed,
  metaMappingController.replaceCatalogItem,
);
