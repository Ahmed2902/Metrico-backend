import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { BrainCoverageService, brainService } from '../business-knowledge/index.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { inventoryCostCoverage } from './cost-coverage.js';

/** The Brain coverage meter combines Brain sections with product-cost coverage, so it lives where both can be read (AHM-291). */
export const brainCoverageService = new BrainCoverageService(brainService, inventoryCostCoverage);

// Mounted under /v1/stores/:storeId/business-brain/coverage, before the Brain router. Any member reads.
export const brainCoverageRouter = Router({ mergeParams: true });
brainCoverageRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);
brainCoverageRouter.get('/', async (req, res) => {
  res.json(await brainCoverageService.read(req.context.storeId!));
});
