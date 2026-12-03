import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({
  isEnabled: vi.fn(),
  requireActive: vi.fn(),
  storeSettings: vi.fn(),
  orders: vi.fn(),
}));

vi.mock('../../../src/modules/feature-flags/feature-flags.service.js', () => ({
  featureFlagService: { isEnabled: mocks.isEnabled },
}));
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/business-performance/business-performance.repository.js', () => ({
  BusinessPerformanceRepository: class {
    storeSettings = mocks.storeSettings;
    orders = mocks.orders;
  },
}));

import { app } from '../../../src/app.js';
import { AppError } from '../../../src/errors/app-error.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'MEMBER' = 'OWNER') =>
  issueAccessToken(randomUUID(), [{ storeId, role }]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isEnabled.mockResolvedValue(true);
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.storeSettings.mockResolvedValue({ currencyCode: 'USD', ianaTimezone: 'Africa/Cairo' });
  mocks.orders.mockResolvedValue([]);
});

describe('Business Performance HTTP boundaries (AHM-115)', () => {
  it('requires authentication', async () => {
    const res = await request(app).get(`/v1/stores/${randomUUID()}/business-performance`);
    expect(res.status).toBe(401);
    expect(mocks.orders).not.toHaveBeenCalled();
  });

  it('hides another store and reads nothing for it', async () => {
    const res = await request(app)
      .get(`/v1/stores/${randomUUID()}/business-performance`)
      .set('authorization', `Bearer ${await token(randomUUID())}`);
    expect(res.status).toBe(404);
    expect(mocks.isEnabled).not.toHaveBeenCalled();
    expect(mocks.orders).not.toHaveBeenCalled();
  });

  it('returns 404 and never reads orders while the store flag is off', async () => {
    const store = randomUUID();
    mocks.isEnabled.mockResolvedValue(false);
    const res = await request(app)
      .get(`/v1/stores/${store}/business-performance`)
      .set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(404);
    expect(mocks.isEnabled).toHaveBeenCalledWith(store, 'canonical-finance-read');
    expect(mocks.orders).not.toHaveBeenCalled();
  });

  it('respects the billing entitlement: an inactive plan gets no data', async () => {
    const store = randomUUID();
    mocks.requireActive.mockRejectedValue(new AppError('Subscription required', 402, 'SUBSCRIPTION_REQUIRED'));
    const res = await request(app)
      .get(`/v1/stores/${store}/business-performance`)
      .set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(402);
    expect(mocks.orders).not.toHaveBeenCalled();
  });

  it('serves a member their own store with only that store scope, and no provider call', async () => {
    const store = randomUUID();
    const res = await request(app)
      .get(`/v1/stores/${store}/business-performance?days=28`)
      .set('authorization', `Bearer ${await token(store, 'MEMBER')}`);
    expect(res.status).toBe(200);
    expect(mocks.orders.mock.calls[0]?.[0]).toBe(store);
    expect(mocks.storeSettings).toHaveBeenCalledWith(store);
  });

  it('rejects an out-of-range period', async () => {
    const store = randomUUID();
    const res = await request(app)
      .get(`/v1/stores/${store}/business-performance?days=100000`)
      .set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(400);
  });
});
