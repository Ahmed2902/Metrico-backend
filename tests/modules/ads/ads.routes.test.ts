import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as AdsServiceModule from '../../../src/modules/ads/ads.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), requireEntitlement: vi.fn(), overview: vi.fn(), entityList: vi.fn(), regions: vi.fn(), trend: vi.fn(), board: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive, requireEntitlement: mocks.requireEntitlement },
}));
vi.mock('../../../src/modules/ads/ads.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AdsServiceModule>()),
  adsService: { useCourierSales: () => {}, overview: mocks.overview, entityList: mocks.entityList, regions: mocks.regions, trend: mocks.trend },
}));

vi.mock('../../../src/modules/ads/ads-board.service.js', () => ({ adsBoardService: { board: mocks.board } }));

import { app } from '../../../src/app.js';
import { AppError } from '../../../src/errors/app-error.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string) => issueAccessToken(randomUUID(), [{ storeId, role: 'MEMBER' }]);
const store = randomUUID();
const entity = randomUUID();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.requireEntitlement.mockResolvedValue({ accessActive: true });
  for (const fn of [mocks.overview, mocks.entityList, mocks.regions, mocks.trend, mocks.board]) fn.mockResolvedValue({ contractVersion: '1' });
});

describe('Ads routes (AHM-194)', () => {
  it('need a session and a store membership', async () => {
    expect((await request(app).get(`/v1/stores/${store}/ads/overview`)).status).toBe(401);
    const other = await request(app).get(`/v1/stores/${randomUUID()}/ads/overview`).set('authorization', `Bearer ${await token(store)}`);
    expect(other.status).toBe(404);
    expect(mocks.overview).not.toHaveBeenCalled();
  });

  it('serve overview, regions, lists and details to a member', async () => {
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/ads/overview?days=14`).set('authorization', auth)).status).toBe(200);
    expect(mocks.overview).toHaveBeenCalledWith(store, expect.objectContaining({ days: 14 }));
    expect((await request(app).get(`/v1/stores/${store}/ads/regions?from=2026-03-01&to=2026-03-10`).set('authorization', auth)).status).toBe(200);
    expect(mocks.regions).toHaveBeenCalledWith(store, expect.objectContaining({ from: '2026-03-01', to: '2026-03-10' }));
    expect((await request(app).get(`/v1/stores/${store}/ads/campaigns?provider=META&limit=5`).set('authorization', auth)).status).toBe(200);
    expect(mocks.entityList).toHaveBeenLastCalledWith(store, 'CAMPAIGN', expect.objectContaining({ provider: 'META', limit: 5 }));
    expect((await request(app).get(`/v1/stores/${store}/ads/ads/${entity}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.entityList).toHaveBeenLastCalledWith(store, 'AD', expect.anything(), entity);
  });

  it('serve the board to a member, and refuse a viewer and a stranger', async () => {
    const url = `/v1/stores/${store}/ads/board?from=2026-03-01&to=2026-03-10`;
    expect((await request(app).get(url)).status).toBe(401);
    const viewer = await issueAccessToken(randomUUID(), [{ storeId: store, role: 'VIEWER' }]);
    expect((await request(app).get(url).set('authorization', `Bearer ${viewer}`)).status).toBe(403);
    expect(mocks.board).not.toHaveBeenCalled();
    expect((await request(app).get(url).set('authorization', `Bearer ${await token(store)}`)).status).toBe(200);
    expect(mocks.board).toHaveBeenCalledWith(store, expect.objectContaining({ from: '2026-03-01', to: '2026-03-10' }));
  });

  it('serve ad groups, one group and the daily trend (AHM-243)', async () => {
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`/v1/stores/${store}/ads/groups?provider=GOOGLE_ADS&campaignId=${entity}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.entityList).toHaveBeenLastCalledWith(store, 'GROUP', expect.objectContaining({ provider: 'GOOGLE_ADS', campaignId: entity }));
    expect((await request(app).get(`/v1/stores/${store}/ads/groups/${entity}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.entityList).toHaveBeenLastCalledWith(store, 'GROUP', expect.anything(), entity);
    expect((await request(app).get(`/v1/stores/${store}/ads/trend?days=14&provider=GOOGLE_ADS`).set('authorization', auth)).status).toBe(200);
    expect(mocks.trend).toHaveBeenCalledWith(store, expect.objectContaining({ days: 14, provider: 'GOOGLE_ADS' }));
    for (const path of ['groups/not-a-uuid', 'trend?days=0', 'trend?from=2026-03-01', 'trend?provider=BING']) {
      expect((await request(app).get(`/v1/stores/${store}/ads/${path}`).set('authorization', auth)).status, path).toBe(400);
    }
  });

  it('keep individual ads for Pro and leave the rest open on Essentials', async () => {
    const auth = `Bearer ${await token(store)}`;
    const refused = new AppError('Pro only', 403, 'PLAN_UPGRADE_REQUIRED');
    mocks.requireEntitlement.mockRejectedValue(refused);
    for (const path of ['ads', `ads/${entity}`]) {
      expect((await request(app).get(`/v1/stores/${store}/ads/${path}`).set('authorization', auth)).status, path).toBe(403);
    }
    expect(mocks.entityList).not.toHaveBeenCalled();
    expect(mocks.requireEntitlement).toHaveBeenCalledWith(store, 'PRODUCT_ADS');
    for (const path of ['overview', 'campaigns', `campaigns/${entity}`, 'groups', `groups/${entity}`, 'trend?days=7', 'regions']) {
      expect((await request(app).get(`/v1/stores/${store}/ads/${path}`).set('authorization', auth)).status, path).toBe(200);
    }
  });

  it('reject bad input and write methods', async () => {
    const auth = `Bearer ${await token(store)}`;
    for (const path of ['overview?days=0', 'overview?from=2026-03-01', 'campaigns?provider=BING', 'ads/not-a-uuid', 'regions?days=9999']) {
      expect((await request(app).get(`/v1/stores/${store}/ads/${path}`).set('authorization', auth)).status, path).toBe(400);
    }
    expect((await request(app).post(`/v1/stores/${store}/ads/overview`).set('authorization', auth).send({})).status).toBe(404);
  });
});
