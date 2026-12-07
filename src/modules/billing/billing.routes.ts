import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { billingController } from './billing.controller.js';

const allowed = requireCapability('manageBilling');

export const billingRouter = Router({ mergeParams: true });
billingRouter.use(requireAuth, requireStoreMembership);
billingRouter.get('/', billingController.read);
// Any authenticated store member can reach Shopify-hosted pricing. Shopify itself enforces
// the merchant's permission to approve charges; this endpoint cannot create a subscription.
billingRouter.get('/portal', billingController.portal);
billingRouter.post('/refresh', allowed, billingController.refresh);
billingRouter.patch('/plan', allowed, billingController.selectPlan);
billingRouter.patch('/ad-provider', allowed, billingController.selectAdProvider);
