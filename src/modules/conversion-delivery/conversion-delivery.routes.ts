import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { conversionDeliveryController } from './conversion-delivery.controller.js';
export const conversionDeliveryRouter = Router({ mergeParams: true });
conversionDeliveryRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);
conversionDeliveryRouter.get(
  '/orders/:orderId/routing',
  conversionDeliveryController.routingPreview,
);
conversionDeliveryRouter.get(
  '/orders/:orderId/journey',
  conversionDeliveryController.customerJourney,
);
conversionDeliveryRouter.get('/acquisition', conversionDeliveryController.acquisition);
