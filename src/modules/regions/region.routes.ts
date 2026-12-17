import { Router } from 'express';
import { z } from 'zod';

import { demoDataMiddleware } from '../demo/index.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { regionService } from './region.service.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** The same period query as the analytics routes: a day count, or both from and to. */
const rangeQuerySchema = z
  .object({ from: date.optional(), to: date.optional(), days: z.coerce.number().int().min(1).max(365).default(30) })
  .refine((value) => Boolean(value.from) === Boolean(value.to), { message: 'from and to must be provided together' });

// Mounted under /v1/stores/:storeId/regions. Region names and counts only; never an address.
export const regionRouter = Router({ mergeParams: true });
regionRouter.use(requireAuth, requireStoreMembership, demoDataMiddleware);
regionRouter.get('/hierarchy', (_req, res) => {
  res.json(regionService.hierarchy());
});
regionRouter.get('/summary', async (req, res) => {
  res.json(await regionService.summary(req.context.storeId!, rangeQuerySchema.parse(req.query)));
});
