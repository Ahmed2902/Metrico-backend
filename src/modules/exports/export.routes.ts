import { Router } from 'express';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { isDemoData } from '../../lib/data-mode.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { exportService } from './export.service.js';

const exportLimit = rateLimit({ name: 'export', max: 30, windowMs: 60 * 60_000, skip: () => env.NODE_ENV === 'test', key: (req) => `${req.context.storeId}:${req.context.userId}` });
const formatSchema = z.enum(['csv', 'xlsx']).default('csv');

// Mounted under /v1/stores/:storeId/exports. Whoever may export (not a Viewer) downloads what they can already see on screen.
export const exportRouter = Router({ mergeParams: true });
exportRouter.use(requireAuth, requireStoreMembership, requireActiveSubscription, requireCapability('exportData'), demoDataMiddleware);
/** A file of the demo says so in its name: once saved, nothing else tells it from a real one. */
const attachment = (filename: string) => `attachment; filename="${isDemoData() ? 'demo-' : ''}${filename}"`;

exportRouter.get('/reports/:reportId', exportLimit, async (req, res) => {
  const { reportId } = z.object({ reportId: z.string().uuid() }).parse(req.params);
  const file = await exportService.reportPdf(req.context.storeId!, reportId);
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', attachment(file.filename));
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.body);
});

// Expenses and the profit and loss are money figures, whatever else a role may export. Checked on the decoded name.
const viewMoney = requireCapability('viewMoney');
exportRouter.get('/:dataset', (req, res, next) => (['expenses', 'profit-and-loss', 'profit-and-loss-orders'].includes(String(req.params.dataset)) ? viewMoney(req, res, next) : next()), exportLimit, async (req, res) => {
  const { dataset } = z.object({ dataset: z.string().max(40) }).parse(req.params);
  const { format, ...filters } = req.query as Record<string, unknown>;
  const file = await exportService.table(req.context.storeId!, dataset, formatSchema.parse(format), filters);
  res.status(200);
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', attachment(file.filename));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Export-Total', String(file.total));
  for await (const chunk of file.chunks()) res.write(chunk);
  res.end();
});
