import { Router } from 'express';
import { requireAuth } from '../../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../../middleware/store.middleware.js';
import { advertisingReconciliationController } from './advertising-reconciliation.controller.js';

const allowed = requireCapability('manageConnections');

export const advertisingReconciliationRouter = Router({ mergeParams: true });
advertisingReconciliationRouter.use(requireAuth, requireStoreMembership, requireCapability('viewMoney'));
advertisingReconciliationRouter.get('/', advertisingReconciliationController.status);
advertisingReconciliationRouter.post('/:provider/sync', allowed, advertisingReconciliationController.sync);
