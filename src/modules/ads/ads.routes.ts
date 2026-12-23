import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { requireActiveSubscription, requireBillingEntitlement } from '../billing/index.js';
import { demoDataMiddleware } from '../demo/index.js';
import { adFundsService } from './ad-funds.service.js';
import { adsBoardService } from './ads-board.service.js';
import { adsEntityQuerySchema, adsRangeSchema, adsService, adsTrendQuerySchema } from './ads.service.js';

const idParams = z.object({ id: z.string().uuid() });

// Mounted under /v1/stores/:storeId/ads. Read-only. The same reads back the MCP tool `metrico_get_ads`.
// Overview, campaigns, groups, trend and regions are open to every plan. Individual ads are Pro (`PRODUCT_ADS`).
export const adsRouter = Router({ mergeParams: true });
adsRouter.use(requireAuth, requireStoreMembership, requireCapability('viewMoney'), requireActiveSubscription, demoDataMiddleware);

adsRouter.get('/overview', async (req, res) => {
  res.json(await adsService.overview(req.context.storeId!, adsRangeSchema.parse(req.query)));
});
// ROAS on top, driver tiles, the by-platform table and the drill-downs, one view per platform tab (AHM-319).
adsRouter.get('/board', async (req, res) => {
  res.json(await adsBoardService.board(req.context.storeId!, adsRangeSchema.parse(req.query)));
});
// How many days of spend each ad account has left (AHM-298).
adsRouter.get('/funds', async (req, res) => {
  res.json(await adFundsService.read(req.context.storeId!));
});
adsRouter.get('/campaigns', async (req, res) => {
  res.json(await adsService.entityList(req.context.storeId!, 'CAMPAIGN', adsEntityQuerySchema.parse(req.query)));
});
adsRouter.get('/campaigns/:id', async (req, res) => {
  res.json(await adsService.entityList(req.context.storeId!, 'CAMPAIGN', adsEntityQuerySchema.parse(req.query), idParams.parse(req.params).id));
});
adsRouter.get('/groups', async (req, res) => {
  res.json(await adsService.entityList(req.context.storeId!, 'GROUP', adsEntityQuerySchema.parse(req.query)));
});
adsRouter.get('/groups/:id', async (req, res) => {
  res.json(await adsService.entityList(req.context.storeId!, 'GROUP', adsEntityQuerySchema.parse(req.query), idParams.parse(req.params).id));
});
adsRouter.get('/trend', async (req, res) => {
  res.json(await adsService.trend(req.context.storeId!, adsTrendQuerySchema.parse(req.query)));
});
adsRouter.get('/ads', requireBillingEntitlement('PRODUCT_ADS'), async (req, res) => {
  res.json(await adsService.entityList(req.context.storeId!, 'AD', adsEntityQuerySchema.parse(req.query)));
});
adsRouter.get('/ads/:id', requireBillingEntitlement('PRODUCT_ADS'), async (req, res) => {
  res.json(await adsService.entityList(req.context.storeId!, 'AD', adsEntityQuerySchema.parse(req.query), idParams.parse(req.params).id));
});
// Which product sales came from a campaign that advertises the product (AHM-317). Links ads to products, so it is Pro like the ads list.
adsRouter.get('/product-sales', requireBillingEntitlement('PRODUCT_ADS'), async (req, res) => {
  res.json(await adsService.productSales(req.context.storeId!, adsRangeSchema.parse(req.query)));
});
adsRouter.get('/regions', async (req, res) => {
  res.json(await adsService.regions(req.context.storeId!, adsRangeSchema.parse(req.query)));
});
