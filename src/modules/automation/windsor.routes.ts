import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireRole, requireStoreMembership } from '../../middleware/store.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { env } from '../../config/env.js';
import { windsorMetaService } from './windsor.service.js';
import { windsorAccountId } from './windsor.client.js';
import { windsorInsightQuery, WindsorMetaReadService } from './windsor.read.js';

export const windsorMetaRouter = Router({ mergeParams: true });
windsorMetaRouter.use(requireAuth, requireStoreMembership, (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
windsorMetaRouter.get('/', async (req, res) => {
  res.json(await windsorMetaService.status(req.context.storeId!));
});
windsorMetaRouter.get('/insights', requireActiveSubscription, async (req, res) => {
  res.json(
    await new WindsorMetaReadService().insights(
      req.context.storeId!,
      windsorInsightQuery.parse(req.query),
    ),
  );
});
windsorMetaRouter.delete('/', requireRole('OWNER', 'ADMIN'), async (req, res) => {
  res.json(await windsorMetaService.disconnect(req.context.storeId!));
});
windsorMetaRouter.use(
  requireActiveSubscription,
  requireRole('OWNER', 'ADMIN'),
  rateLimit({
    name: 'windsor-management',
    max: 40,
    windowMs: 300_000,
    key: (req) => req.context.storeId!,
    skip: () => env.NODE_ENV === 'test',
  }),
);
const empty = z.object({}).strict();
windsorMetaRouter.post(
  '/authorize',
  rateLimit({
    name: 'windsor-authorize',
    max: 5,
    windowMs: 3_600_000,
    key: (req) => req.context.storeId!,
    skip: () => env.NODE_ENV === 'test',
  }),
  async (req, res) => {
    empty.parse(req.body ?? {});
    res.json(await windsorMetaService.authorize(req.context.storeId!));
  },
);
windsorMetaRouter.post('/complete', async (req, res) => {
  empty.parse(req.body ?? {});
  res.json(await windsorMetaService.complete(req.context.storeId!));
});
windsorMetaRouter.post('/account', async (req, res) => {
  const input = z.object({ accountId: windsorAccountId }).strict().parse(req.body);
  res.json(await windsorMetaService.select(req.context.storeId!, input.accountId));
});
windsorMetaRouter.post('/sync', async (req, res) => {
  empty.parse(req.body ?? {});
  res.json(await windsorMetaService.sync(req.context.storeId!, true));
});
windsorMetaRouter.patch('/settings', async (req, res) => {
  const input = z.object({ reportingEnabled: z.boolean() }).strict().parse(req.body);
  res.json(await windsorMetaService.settings(req.context.storeId!, input.reportingEnabled));
});
