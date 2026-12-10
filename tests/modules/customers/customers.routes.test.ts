import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as CustomersServiceModule from '../../../src/modules/customers/customers.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), read: vi.fn(), campaignRetention: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/customers/customers.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof CustomersServiceModule>()),
  customersService: { read: mocks.read, campaignRetention: mocks.campaignRetention },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string) => issueAccessToken(randomUUID(), [{ storeId, role: 'MEMBER' }]);
const store = randomUUID();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.read.mockResolvedValue({ contractVersion: 1 });
  mocks.campaignRetention.mockResolvedValue({ state: 'CAPTURED', campaigns: [] });
});

describe('Customers route (AHM-188)', () => {
  it('needs a session and a store membership', async () => {
    expect((await request(app).get(`/v1/stores/${store}/customers`)).status).toBe(401);
    const other = await request(app).get(`/v1/stores/${randomUUID()}/customers`).set('authorization', `Bearer ${await token(store)}`);
    expect(other.status).toBe(404);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('lets a member read it with the comparison on by default', async () => {
    const res = await request(app).get(`/v1/stores/${store}/customers?days=14`).set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith(store, expect.objectContaining({ days: 14, compare: true }));
  });

  it('passes a range and a switched-off comparison through, and rejects bad input', async () => {
    const auth = `Bearer ${await token(store)}`;
    const ok = await request(app).get(`/v1/stores/${store}/customers?from=2026-03-01&to=2026-03-31&compare=false`).set('authorization', auth);
    expect(ok.status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith(store, expect.objectContaining({ from: '2026-03-01', to: '2026-03-31', compare: false }));
    for (const query of ['compare=maybe', 'from=2026-03-01', 'days=0']) {
      expect((await request(app).get(`/v1/stores/${store}/customers?${query}`).set('authorization', auth)).status).toBe(400);
    }
  });
});

describe('Campaign retention route (AHM-261)', () => {
  const viewer = (storeId: string) => issueAccessToken(randomUUID(), [{ storeId, role: 'VIEWER' }]);

  it('lets a member read it, and keeps it from a viewer because it carries contribution per customer', async () => {
    const ok = await request(app).get(`/v1/stores/${store}/customers/campaigns`).set('authorization', `Bearer ${await token(store)}`);
    expect(ok.status).toBe(200);
    expect(mocks.campaignRetention).toHaveBeenCalledWith(store);
    mocks.campaignRetention.mockClear();
    const denied = await request(app).get(`/v1/stores/${store}/customers/campaigns`).set('authorization', `Bearer ${await viewer(store)}`);
    expect(denied.status).toBe(403);
    expect(mocks.campaignRetention).not.toHaveBeenCalled();
  });
});
