import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { canViewMoney } from '../stores/index.js';
import { urgentAlertsService } from './urgent-alerts.service.js';

const hour = z.number().int().min(0).max(23);
const settingsSchema = z
  .object({ adsNoOrders: z.boolean(), adFunds: z.boolean(), refusals: z.boolean(), guardrails: z.boolean(), quietFromHour: hour, quietToHour: hour })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

// Mounted under /v1/stores/:storeId/urgent-alerts. The switch for all business alerts is the `business-alerts` flag; these are the choices behind it.
export const urgentAlertsRouter = Router({ mergeParams: true });
urgentAlertsRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

urgentAlertsRouter.get('/', async (req, res) => {
  const result = await urgentAlertsService.read(req.context.storeId!);
  // The wording of the other alerts holds spend and margin, which a scrub by field name would not find.
  const money = canViewMoney(req.context.role);
  res.json({ ...result, recent: money ? result.recent : result.recent.filter((a) => a.type === 'REFUSALS'), recentRestricted: !money });
});
urgentAlertsRouter.put('/settings', requireCapability('manageFeatureFlags'), async (req, res) => {
  res.json(await urgentAlertsService.save(req.context.storeId!, settingsSchema.parse(req.body), req.context.userId ?? null));
});
