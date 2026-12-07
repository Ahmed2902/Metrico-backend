import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as HealthServiceModule from '../../../src/modules/delivery-health/delivery-health.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), read: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/delivery-health/delivery-health.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof HealthServiceModule>()),
  deliveryHealthService: { read: mocks.read },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string) => issueAccessToken(randomUUID(), [{ storeId, role: 'MEMBER' }]);
const store = randomUUID();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.read.mockResolvedValue({ contractVersion: '1' });
});

describe('Event delivery route (AHM-235)', () => {
  it('needs a session and a store membership', async () => {
    expect((await request(app).get(`/v1/stores/${store}/event-delivery`)).status).toBe(401);
    const other = await request(app).get(`/v1/stores/${randomUUID()}/event-delivery`).set('authorization', `Bearer ${await token(store)}`);
    expect(other.status).toBe(404);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('lets a member read it with the query passed through', async () => {
    const res = await request(app).get(`/v1/stores/${store}/event-delivery?days=14&provider=META&compare=false`).set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith(store, expect.objectContaining({ days: '14', provider: 'META', compare: 'false' }));
  });
});
