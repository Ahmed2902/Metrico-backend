import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { env } from '../../config/env.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { featureFlagController } from './feature-flags.controller.js';

// A switch can count a store's orders of 400 days before it answers.
const switchLimit = rateLimit({ name: 'feature-flag-write', max: 60, windowMs: 60 * 60_000, key: (req) => `${req.context.storeId}:${req.context.userId}`, skip: () => env.NODE_ENV === 'test' });

// Flags never grant access: membership, role and subscription checks always run first.
export const featureFlagRouter = Router({ mergeParams: true });
featureFlagRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);
featureFlagRouter.get('/', featureFlagController.list);
featureFlagRouter.put('/:key', requireCapability('manageFeatureFlags'), switchLimit, featureFlagController.set);
