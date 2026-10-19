import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireRole, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { env } from '../../config/env.js';
import { makeConnectSchema, makeMetaService, makeSettingsSchema } from './make.service.js';
import { testMakeCapi } from './make.capi.js';
export const makeMetaRouter = Router({ mergeParams: true });
makeMetaRouter.use(requireAuth, requireStoreMembership, (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
makeMetaRouter.get('/', async (req, res) => {
  res.json(await makeMetaService.status(req.context.storeId!));
});
makeMetaRouter.delete('/', requireRole('OWNER', 'ADMIN'), async (req, res) => {
  res.json(await makeMetaService.disconnect(req.context.storeId!));
});
makeMetaRouter.delete('/reports', requireRole('OWNER', 'ADMIN'), async (req, res) => {
  res.json(await makeMetaService.clearReports(req.context.storeId!));
});
makeMetaRouter.use(
  requireActiveSubscription,
  requireRole('OWNER', 'ADMIN'),
  rateLimit({
    name: 'make-management',
    max: 30,
    windowMs: 300_000,
    key: (req) => req.context.storeId!,
    skip: () => env.NODE_ENV === 'test',
  }),
);
makeMetaRouter.post('/connect', async (req, res) => {
  res.json(await makeMetaService.connect(req.context.storeId!, makeConnectSchema.parse(req.body)));
});
const empty = (v: unknown) =>
  z
    .object({})
    .strict()
    .parse(v ?? {});
makeMetaRouter.post('/scenarios', async (req, res) => {
  empty(req.body);
  res.json(await makeMetaService.provision(req.context.storeId!));
});
makeMetaRouter.post('/verify', async (req, res) => {
  empty(req.body);
  res.json(await makeMetaService.verify(req.context.storeId!));
});
makeMetaRouter.post('/sync', async (req, res) => {
  empty(req.body);
  res.json(await makeMetaService.sync(req.context.storeId!, true));
});
makeMetaRouter.patch('/settings', async (req, res) => {
  res.json(
    await makeMetaService.settings(req.context.storeId!, makeSettingsSchema.parse(req.body)),
  );
});
makeMetaRouter.post('/test-capi', async (req, res) => {
  const input = z
    .object({
      testEventCode: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9_-]{3,100}$/),
    })
    .strict()
    .parse(req.body);
  res.json(await testMakeCapi(req.context.storeId!, input.testEventCode));
});
