import { Router } from 'express';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { demoDataMiddleware } from '../demo/index.js';
import { auditQuerySchema, auditService } from './audit.service.js';

// Mounted under /v1/stores/:storeId/audit. Owners and Admins read the history; nobody can change it through the API.
export const auditRouter = Router({ mergeParams: true });
auditRouter.use(requireAuth, requireStoreMembership, requireCapability('viewAudit'), demoDataMiddleware);
auditRouter.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await auditService.list(req.context.storeId!, auditQuerySchema.parse(req.query)));
});
auditRouter.get('/catalogue', (_req, res) => {
  res.json(auditService.catalogue());
});
