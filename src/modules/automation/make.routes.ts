import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireRole, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { env } from '../../config/env.js';
import { makeConnectSchema, makeMetaService, makeSettingsSchema } from './make.service.js';
import { testMakeCapi } from './make.capi.js';
import { makeHttpPocService } from './make.http-poc.js';
import { makeMerchantPocService, merchantPocInput } from './make.merchant-poc.js';
import { makeInsightQuery, makeDeliveryQuery, makeMetaReadService } from './make.read.js';
export const makeMetaRouter = Router({ mergeParams: true });
makeMetaRouter.use(requireAuth, requireStoreMembership, (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
makeMetaRouter.get('/', async (req, res) => {
  res.json(await makeMetaService.status(req.context.storeId!));
});
makeMetaRouter.get('/insights', requireActiveSubscription, async (req, res) => {
  res.json(
    await makeMetaReadService.insights(req.context.storeId!, makeInsightQuery.parse(req.query)),
  );
});
makeMetaRouter.get('/deliveries', requireActiveSubscription, async (req, res) => {
  res.json(
    await makeMetaReadService.deliveries(req.context.storeId!, makeDeliveryQuery.parse(req.query)),
  );
});
// Private, store-allowlisted HTTP transport test. It is NOT merchant OAuth or
// a production data source; no result is written to reporting tables.
makeMetaRouter.get('/http-poc', requireRole('OWNER', 'ADMIN'), async (req, res) => {
  res.json({
    ...makeHttpPocService.status(req.context.storeId!),
    merchantAuthorization: makeMerchantPocService.status(req.context.storeId!),
  });
});
makeMetaRouter.post(
  '/http-poc',
  requireRole('OWNER', 'ADMIN'),
  rateLimit({
    // Keep the development A/B test throttled without blocking the A → B → A smoke test.
    // A new bucket name prevents the previous 3/hour Redis cooldown from persisting.
    name: 'make-http-poc-v2',
    max: 12,
    windowMs: 600_000,
    key: (req) => req.context.storeId!,
    skip: () => env.NODE_ENV === 'test',
  }),
  async (req, res) => {
    const input = z.object({ account: z.enum(['A', 'B']) }).strict().parse(req.body);
    res.json(await makeHttpPocService.run(req.context.storeId!, input.account));
  },
);

// Isolated external-merchant Make credential request: owner/admin-initiated
// invitation only; never registers an account or activates a shared connection.
makeMetaRouter.post(
  '/http-poc/merchant-request',
  requireRole('OWNER', 'ADMIN'),
  rateLimit({
    name: 'make-merchant-poc',
    max: 2,
    windowMs: 86_400_000,
    key: (req) => req.context.storeId!,
    skip: () => env.NODE_ENV === 'test',
  }),
  async (req, res) => {
    const input = merchantPocInput.parse(req.body);
    res.json(await makeMerchantPocService.create(req.context.storeId!, input));
  },
);
makeMetaRouter.post(
  '/http-poc/merchant-status',
  requireRole('OWNER', 'ADMIN'),
  rateLimit({
    name: 'make-merchant-poc-status',
    max: 12,
    windowMs: 3_600_000,
    key: (req) => req.context.storeId!,
    skip: () => env.NODE_ENV === 'test',
  }),
  async (req, res) => {
    const input = z.object({ receipt: z.string().min(20).max(1024) }).strict().parse(req.body);
    res.json(await makeMerchantPocService.check(req.context.storeId!, input.receipt));
  },
);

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
