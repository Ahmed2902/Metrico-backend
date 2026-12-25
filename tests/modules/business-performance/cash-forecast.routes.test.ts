import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), forecast: vi.fn(), settings: vi.fn(), saveSettings: vi.fn(), balances: vi.fn(), addBalance: vi.fn(), enabled: vi.fn() }));
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive, requireEntitlement: mocks.requireActive },
}));
vi.mock('../../../src/modules/feature-flags/feature-flags.service.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), featureFlagService: { isEnabled: mocks.enabled, useRefundTaxCheck: () => undefined } }));
vi.mock('../../../src/modules/business-performance/cash-forecast.service.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), cashForecastService: { read: mocks.forecast } }));
vi.mock('../../../src/modules/business-performance/cash-settings.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cashSettingsService: { settings: mocks.settings, saveSettings: mocks.saveSettings, balances: mocks.balances, addBalance: mocks.addBalance },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const store = randomUUID();
const base = `/v1/stores/${store}/business-performance`;
const auth = async (storeId = store) => `Bearer ${await issueAccessToken(randomUUID(), [{ storeId, role: 'OWNER' }])}`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true, entitlements: {} });
  mocks.enabled.mockResolvedValue(true);
  for (const mock of [mocks.forecast, mocks.settings, mocks.saveSettings, mocks.balances, mocks.addBalance]) mock.mockResolvedValue({ ok: true });
});

describe('cash forecast routes', () => {
  it('need a session and a membership of this store', async () => {
    expect((await request(app).get(`${base}/cash-forecast`)).status).toBe(401);
    expect((await request(app).get(`${base}/cash-forecast`).set('authorization', await auth(randomUUID()))).status).toBe(404);
    expect(mocks.forecast).not.toHaveBeenCalled();
  });

  it('are hidden while the store flag is off: the forecast answers 404, the settings and balances stay', async () => {
    mocks.enabled.mockResolvedValue(false);
    const get = async (path: string) => request(app).get(`${base}/${path}`).set('authorization', await auth());
    const hidden = await get('cash-forecast');
    expect([hidden.status, hidden.body.error?.code ?? hidden.body.code]).toEqual([404, 'CASH_FORECAST_NOT_ENABLED']);
    expect(mocks.enabled).toHaveBeenCalledWith(store, 'cash-forecast');
    expect(mocks.forecast).not.toHaveBeenCalled();
    expect([(await get('cash-settings')).status, (await get('cash-balances')).status]).toEqual([200, 200]);
  });

  it('read the forecast with the contract’s defaults and limits', async () => {
    const get = async (query: string) => request(app).get(`${base}/cash-forecast${query}`).set('authorization', await auth());
    expect((await get('')).status).toBe(200);
    expect(mocks.forecast).toHaveBeenLastCalledWith(store, { weeks: 13, includeSuggested: false, adSpendChangePercent: 0 });
    expect((await get('?weeks=4&includeSuggested=true&adSpendChangePercent=-50')).status).toBe(200);
    expect(mocks.forecast).toHaveBeenLastCalledWith(store, { weeks: 4, includeSuggested: true, adSpendChangePercent: -50 });
    for (const bad of ['?weeks=3', '?weeks=14', '?includeSuggested=1', '?adSpendChangePercent=201', '?adSpendChangePercent=-101']) expect((await get(bad)).status, bad).toBe(400);
  });

  it('save any subset of the settings, and refuse unknown fields before the service runs', async () => {
    const put = async (body: object) => request(app).put(`${base}/cash-settings`).set('authorization', await auth()).send(body);
    expect((await put({ codPayoutDelayDays: 7, lowCashLevel: null })).status).toBe(200);
    expect(mocks.saveSettings).toHaveBeenCalledWith(store, expect.any(String), { codPayoutDelayDays: 7, lowCashLevel: null });
    expect((await put({ storeId: randomUUID() })).status).toBe(400);
    expect((await put({ cardPayoutDelayDays: 61 })).status).toBe(400);
    expect(mocks.saveSettings).toHaveBeenCalledTimes(1);
  });

  it('add a balance and never change one', async () => {
    const post = async (body: object) => request(app).post(`${base}/cash-balances`).set('authorization', await auth()).send(body);
    expect((await post({ amount: -20, asOfDate: '2026-03-01', note: null })).status).toBe(201);
    expect(mocks.addBalance).toHaveBeenCalledWith(store, expect.any(String), { amount: -20, asOfDate: '2026-03-01', note: null });
    expect((await post({ amount: '20', asOfDate: '2026-03-01', note: null })).status).toBe(400);
    expect((await request(app).get(`${base}/cash-balances`).set('authorization', await auth())).status).toBe(200);
    for (const method of ['put', 'patch', 'delete'] as const) expect((await request(app)[method](`${base}/cash-balances/${randomUUID()}`).set('authorization', await auth())).status, method).toBe(404);
  });

  it('are refused in demo mode when they write', async () => {
    const response = await request(app).post(`${base}/cash-balances`).set('authorization', await auth()).set('X-Metrico-Data-Mode', 'demo').send({ amount: 1, asOfDate: '2026-03-01', note: null });
    expect(response.status).toBe(409);
    expect(mocks.addBalance).not.toHaveBeenCalled();
  });
});
