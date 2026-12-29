import { createHash } from 'node:crypto';

import { Router, type Request } from 'express';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { MAX_EXPIRY_DAYS, reportLinkService } from './report-link.service.js';

const allowed = requireCapability('shareReports');
const writeLimit = rateLimit({ name: 'report-link-write', max: 60, windowMs: 60 * 60_000, key: (req) => `${req.context.storeId}:${req.context.userId}` });
const idParam = z.object({ linkId: z.string().uuid() });
const createSchema = z
  .object({ reportId: z.string().uuid(), expiresInDays: z.number().int().min(1).max(MAX_EXPIRY_DAYS).optional(), neverExpires: z.boolean().optional() })
  .strict()
  .refine((v) => !(v.neverExpires && v.expiresInDays !== undefined), 'Choose an expiry or "never expires", not both');

// Mounted under /v1/stores/:storeId/report-links. Members see which links exist; owners and admins create, revoke and read access logs.
export const reportLinkRouter = Router({ mergeParams: true });
reportLinkRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, demoDataMiddleware);
reportLinkRouter.get('/', async (req, res) => {
  const { reportId } = z.object({ reportId: z.string().uuid().optional() }).parse(req.query);
  res.json(await reportLinkService.list(req.context.storeId!, reportId));
});
reportLinkRouter.post('/', allowed, writeLimit, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json(await reportLinkService.create(req.context.storeId!, req.context.userId ?? null, createSchema.parse(req.body)));
});
reportLinkRouter.post('/:linkId/revoke', allowed, writeLimit, async (req, res) => {
  res.json(await reportLinkService.revoke(req.context.storeId!, req.context.userId ?? null, idParam.parse(req.params).linkId));
});
reportLinkRouter.get('/:linkId/access', allowed, async (req, res) => {
  const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
  res.json(await reportLinkService.accessLog(req.context.storeId!, idParam.parse(req.params).linkId, limit));
});

/** The country a CDN reports for the caller, if it reports one. The address itself is never read, so it cannot be stored. */
export function coarseCountry(req: Pick<Request, 'headers'>): string | null {
  const raw = req.headers['cf-ipcountry'] ?? req.headers['x-vercel-ip-country'];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.toUpperCase();
  return value && /^[A-Z]{2}$/.test(value) && value !== 'XX' && value !== 'T1' ? value : null;
}

// Mounted at /v1/public/reports, no sign-in. Limited per caller address and per link, so a token cannot be guessed or hammered.
const skipInTest = () => env.NODE_ENV === 'test';
const publicLimit = rateLimit({ name: 'public-report', max: 60, windowMs: 5 * 60_000, skip: skipInTest });
const perLinkLimit = rateLimit({ name: 'public-report-link', max: 300, windowMs: 60 * 60_000, skip: skipInTest, key: (req) => createHash('sha256').update(String(req.params.token ?? '')).digest('hex').slice(0, 32) });
export const publicReportRouter = Router();
publicReportRouter.get('/:token', publicLimit, perLinkLimit, async (req, res) => {
  const token = z.string().max(200).parse(req.params.token);
  const view = await reportLinkService.publicRead(token, coarseCountry(req));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.json(view);
});
