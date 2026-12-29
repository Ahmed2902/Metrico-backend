import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { REPORT_TYPE_KEYS } from './report-readiness.js';
import { reportService } from './report.service.js';

const allowed = requireCapability('createReports');
const writeLimit = rateLimit({ name: 'report-write', max: 60, windowMs: 60 * 60_000, key: (req) => `${req.context.storeId}:${req.context.userId}` });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-03-01');
const requestSchema = z.object({ type: z.enum(REPORT_TYPE_KEYS), from: date, to: date }).strict();
const idParam = z.object({ reportId: z.string().uuid() });

// Mounted under /v1/stores/:storeId/reports. Members read; owners and admins make reports and corrections.
export const reportRouter = Router({ mergeParams: true });
reportRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);

reportRouter.get('/', async (req, res) => {
  const query = z
    .object({
      type: z.enum(REPORT_TYPE_KEYS).optional(),
      includeSuperseded: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
      limit: z.coerce.number().int().min(1).max(100).default(25),
      cursor: z.string().uuid().optional(),
    })
    .parse(req.query);
  res.json(await reportService.list(req.context.storeId!, query));
});
reportRouter.get('/readiness', async (req, res) => {
  res.json(await reportService.readiness(req.context.storeId!, requestSchema.parse(req.query)));
});
reportRouter.post('/', allowed, writeLimit, async (req, res) => {
  res.status(201).json(await reportService.create(req.context.storeId!, req.context.userId ?? null, requestSchema.parse(req.body)));
});
reportRouter.get('/:reportId', async (req, res) => {
  const { reportId } = idParam.parse(req.params);
  res.json(await reportService.get(req.context.storeId!, reportId));
});
reportRouter.post('/:reportId/corrections', allowed, writeLimit, async (req, res) => {
  const { reportId } = idParam.parse(req.params);
  const body = z.object({ reason: z.string().trim().min(3, 'Say why, in a few words').max(500) }).strict().parse(req.body);
  res.status(201).json(await reportService.correct(req.context.storeId!, req.context.userId ?? null, reportId, body.reason));
});
