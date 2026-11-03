import { Router } from 'express';
import { z } from 'zod';
import {
  requireRecoveryPreview,
  purchaseRecoveryPreview,
  recoveryReadiness,
} from './recovery-preview.js';

// Mounted only after the existing authentication, store, subscription and role guards.
export const recoveryPreviewRouter = Router({ mergeParams: true });
recoveryPreviewRouter.use((req, _res, next) => {
  requireRecoveryPreview(req.context.storeId!);
  next();
});
recoveryPreviewRouter.get('/readiness', async (req, res) => {
  res.json(await recoveryReadiness(req.context.storeId!));
});
recoveryPreviewRouter.get('/orders/:orderId', async (req, res) => {
  res.json(await purchaseRecoveryPreview(req.context.storeId!, z.uuid().parse(req.params.orderId)));
});
