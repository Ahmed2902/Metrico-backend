import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { SETUP_STEPS, setupStatusService } from './setup-status.service.js';

const stepParam = z.object({ step: z.enum(SETUP_STEPS) });

// Mounted under /v1/stores/:storeId/setup. Any member reads the checklist; Owners and Admins skip a step.
export const setupStatusRouter = Router({ mergeParams: true });
setupStatusRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);
setupStatusRouter.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await setupStatusService.read(req.context.storeId!));
});
setupStatusRouter.post('/steps/:step/skip', requireCapability('editSettings'), async (req, res) => {
  res.json(await setupStatusService.skip(req.context.storeId!, stepParam.parse(req.params).step, req.context.userId ?? null));
});
setupStatusRouter.delete('/steps/:step/skip', requireCapability('editSettings'), async (req, res) => {
  res.json(await setupStatusService.unskip(req.context.storeId!, stepParam.parse(req.params).step));
});
