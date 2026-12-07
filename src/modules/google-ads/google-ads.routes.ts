import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription, requireAdProviderEntitlement } from '../billing/index.js';
import { googleAdsController } from './google-ads.controller.js';

const allowed = requireCapability('manageConnections');

export const googleAdsRouter = Router();
googleAdsRouter.get('/callback', googleAdsController.completeInstall);

export const googleAdsStoreRouter = Router({ mergeParams: true });
googleAdsStoreRouter.use(requireAuth, requireStoreMembership);
googleAdsStoreRouter.get('/status', googleAdsController.status);
googleAdsStoreRouter.post('/disconnect', allowed, googleAdsController.disconnect);
googleAdsStoreRouter.use(requireActiveSubscription, requireAdProviderEntitlement('GOOGLE_ADS'));
googleAdsStoreRouter.get('/customers', allowed, googleAdsController.customers);
googleAdsStoreRouter.post('/install', allowed, googleAdsController.startInstall);
googleAdsStoreRouter.post('/configure', allowed, googleAdsController.configure);
googleAdsStoreRouter.post('/sync', allowed, googleAdsController.sync);
