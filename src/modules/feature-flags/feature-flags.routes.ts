import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { featureFlagController } from './feature-flags.controller.js';

// Flags never grant access: membership, role and subscription checks always run first.
export const featureFlagRouter = Router({ mergeParams: true });
featureFlagRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);
featureFlagRouter.get('/', featureFlagController.list);
featureFlagRouter.put('/:key', requireCapability('manageFeatureFlags'), featureFlagController.set);
