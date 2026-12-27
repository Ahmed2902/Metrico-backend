import { Router } from 'express';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { REPORT_TYPE_KEYS } from '../reports/index.js';
import { MAX_EXTERNAL_RECIPIENTS, reportScheduleService } from './report-schedule.service.js';

const allowed = requireCapability('shareReports');
const writeLimit = rateLimit({ name: 'report-schedule-write', max: 60, windowMs: 60 * 60_000, key: (req) => `${req.context.storeId}:${req.context.userId}` });
const runLimit = rateLimit({ name: 'report-schedule-run', max: 10, windowMs: 60 * 60_000, key: (req) => `${req.context.storeId}:${req.context.userId}` });
const idParam = z.object({ scheduleId: z.string().uuid() });

const base = {
  reportType: z.enum(REPORT_TYPE_KEYS),
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
  weekday: z.number().int().min(1).max(7).nullable().optional(),
  dayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, 24-hour'),
  format: z.enum(['EMAIL_PDF', 'EMAIL_LINK']),
  memberUserIds: z.array(z.string().uuid()).max(50),
  externalEmails: z.array(z.string().trim().email().max(254)).max(MAX_EXTERNAL_RECIPIENTS),
};
const createSchema = z.object(base).strict();
const updateSchema = z.object({ ...base, enabled: z.boolean() }).partial().strict().refine((v) => Object.keys(v).length > 0, 'Nothing to change');

// Mounted under /v1/stores/:storeId/report-schedules. Members can see schedules; owners and admins change them.
export const reportScheduleRouter = Router({ mergeParams: true });
reportScheduleRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription);
reportScheduleRouter.get('/', async (req, res) => {
  res.json(await reportScheduleService.list(req.context.storeId!));
});
reportScheduleRouter.post('/', allowed, writeLimit, async (req, res) => {
  res.status(201).json(await reportScheduleService.create(req.context.storeId!, req.context.userId ?? null, createSchema.parse(req.body)));
});
// Ready-made reports (AHM-294). Defined before /:scheduleId so "templates" is not read as an id.
const templateParam = z.object({ templateKey: z.string().min(1).max(60) });
reportScheduleRouter.get('/templates', async (req, res) => {
  res.json(await reportScheduleService.templates(req.context.storeId!));
});
reportScheduleRouter.post('/templates/:templateKey/turn-on', allowed, writeLimit, async (req, res) => {
  res.status(201).json(await reportScheduleService.turnOnTemplate(req.context.storeId!, req.context.userId!, templateParam.parse(req.params).templateKey));
});
reportScheduleRouter.post('/templates/:templateKey/sample', runLimit, async (req, res) => {
  res.status(202).json(await reportScheduleService.sendSample(req.context.storeId!, req.context.userId!, templateParam.parse(req.params).templateKey));
});
// The report email in Settings: one list of addresses, a weekly switch and a monthly switch.
const emailsSchema = z.object({ emails: z.array(z.string().trim().email().max(254)).min(1, 'Add an email address').max(MAX_EXTERNAL_RECIPIENTS), weekly: z.boolean(), monthly: z.boolean() }).strict();
reportScheduleRouter.get('/emails', demoDataMiddleware, async (req, res) => {
  res.json(await reportScheduleService.emails(req.context.storeId!));
});
const previewQuery = z.object({ report: z.enum(['weekly', 'monthly']) }).strict();
reportScheduleRouter.get('/emails/preview', requireCapability('viewMoney'), demoDataMiddleware, async (req, res) => {
  res.json(await reportScheduleService.previewEmail(req.context.storeId!, previewQuery.parse(req.query).report));
});
reportScheduleRouter.put('/emails', allowed, writeLimit, async (req, res) => {
  res.json(await reportScheduleService.setEmails(req.context.storeId!, req.context.userId ?? null, emailsSchema.parse(req.body)));
});
reportScheduleRouter.get('/:scheduleId', async (req, res) => {
  res.json(await reportScheduleService.get(req.context.storeId!, idParam.parse(req.params).scheduleId));
});
reportScheduleRouter.patch('/:scheduleId', allowed, writeLimit, async (req, res) => {
  res.json(await reportScheduleService.update(req.context.storeId!, idParam.parse(req.params).scheduleId, updateSchema.parse(req.body)));
});
reportScheduleRouter.delete('/:scheduleId', allowed, writeLimit, async (req, res) => {
  res.json(await reportScheduleService.remove(req.context.storeId!, idParam.parse(req.params).scheduleId));
});
reportScheduleRouter.post('/:scheduleId/run', allowed, runLimit, async (req, res) => {
  res.status(202).json(await reportScheduleService.runNow(req.context.storeId!, idParam.parse(req.params).scheduleId));
});
reportScheduleRouter.get('/:scheduleId/deliveries', async (req, res) => {
  const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25) }).parse(req.query);
  res.json(await reportScheduleService.history(req.context.storeId!, idParam.parse(req.params).scheduleId, limit));
});

// Public, no sign-in: the one-click unsubscribe in report emails. It changes state, so it is a POST (mail scanners open GET links).
const unsubscribeLimit = rateLimit({ name: 'report-unsubscribe', max: 30, windowMs: 10 * 60_000, skip: () => env.NODE_ENV === 'test' });
export const reportUnsubscribeRouter = Router();
reportUnsubscribeRouter.post('/unsubscribe/:token', unsubscribeLimit, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await reportScheduleService.unsubscribe(z.string().max(200).parse(req.params.token)));
});
