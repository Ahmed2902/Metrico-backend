import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireRole, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { featureFlagController } from './feature-flags.controller.js';

// Flags never grant access: membership, role and subscription checks always run first.
export const featureFlagRouter = Router({ mergeParams: true });
featureFlagRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);
featureFlagRouter.get('/', featureFlagController.list);
featureFlagRouter.put('/:key', requireRole('OWNER', 'ADMIN'), featureFlagController.set);
