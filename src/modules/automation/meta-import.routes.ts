import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../errors/app-error.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireRole, requireStoreMembership } from '../../middleware/store.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { env } from '../../config/env.js';
import { requireActiveSubscription } from '../billing/billing.middleware.js';
import { metaDailySchema } from './meta-import.schema.js';
import { metaImportService } from './meta-import.service.js';

export const metaImportStoreRouter = Router({ mergeParams: true });
metaImportStoreRouter.use(requireAuth, requireStoreMembership, (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
// Disabling and deleting an import remain available after subscription expiry.
metaImportStoreRouter.delete('/key', requireRole('OWNER', 'ADMIN'), async (req, res) => {
  res.json(await metaImportService.revoke(req.context.storeId!));
});
metaImportStoreRouter.delete('/reports', requireRole('OWNER', 'ADMIN'), async (req, res) => {
  res.json(await metaImportService.clearReports(req.context.storeId!));
});
metaImportStoreRouter.use(requireActiveSubscription);
metaImportStoreRouter.get('/', async (req, res) => {
  res.json(await metaImportService.status(req.context.storeId!));
});
metaImportStoreRouter.post('/key', requireRole('OWNER', 'ADMIN'), async (req, res) => {
  z.object({})
    .strict()
    .parse(req.body ?? {});
  res.json(await metaImportService.rotate(req.context.storeId!));
});

export const metaImportIngressRouter = Router();
metaImportIngressRouter.use(
  rateLimit({
    name: 'automation-source',
    max: 1_200,
    windowMs: 300_000,
    key: (req) => req.ip || req.socket.remoteAddress || 'unknown',
    skip: () => env.NODE_ENV === 'test',
  }),
);
metaImportIngressRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
function key(header?: string) {
  if (!header?.startsWith('Bearer '))
    throw new AppError(
      'Send the import key in the Authorization: Bearer header.',
      401,
      'IMPORT_KEY_REQUIRED',
    );
  return header.slice(7).trim();
}
metaImportIngressRouter.post('/check', async (req, res) => {
  const token = key(req.get('authorization'));
  z.object({})
    .strict()
    .parse(req.body ?? {});
  res.json(await metaImportService.receive(token));
});
metaImportIngressRouter.post('/daily', async (req, res) => {
  const token = key(req.get('authorization'));
  res.json(await metaImportService.receive(token, metaDailySchema.parse(req.body)));
});
