import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireStoreMembership } from '../../middleware/store.middleware.js';
import { livePrisma } from '../../lib/prisma.js';
import { readDemoCatalog } from './demo.service.js';

export const demoRouter = Router({ mergeParams: true });
demoRouter.use(requireAuth, requireStoreMembership);
demoRouter.get('/', async (req, res) => {
  const storeId = req.context.storeId!;
  const [catalog, campaignCount, nativeCampaignCount] = await Promise.all([
    readDemoCatalog(storeId),
    livePrisma.advertisingCampaign.count({ where: { account: { storeId }, deletedAt: null } }),
    livePrisma.tikTokCampaign.count({ where: { advertiser: { storeId }, deletedAt: null } }),
  ]);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    available: catalog.products.length > 0,
    hasLiveCampaigns: campaignCount > 0 || nativeCampaignCount > 0,
    productCount: catalog.products.length,
    reason: catalog.products.length ? null : 'Sync at least one Shopify product and variant first.',
  });
});
