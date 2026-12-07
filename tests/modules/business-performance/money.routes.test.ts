import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as MoneyServiceModule from '../../../src/modules/business-performance/money.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), read: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/business-performance/money.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof MoneyServiceModule>()),
  moneyService: { read: mocks.read },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string, role: 'OWNER' | 'MEMBER' = 'MEMBER') => issueAccessToken(randomUUID(), [{ storeId, role }]);
const store = randomUUID();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  mocks.read.mockResolvedValue({ contractVersion: 1 });
});

describe('Money in & out route (AHM-184)', () => {
  it('needs a session and a store membership', async () => {
    expect((await request(app).get(`/v1/stores/${store}/business-performance/money`)).status).toBe(401);
    const other = await request(app).get(`/v1/stores/${randomUUID()}/business-performance/money`).set('authorization', `Bearer ${await token(store)}`);
    expect(other.status).toBe(404);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('lets a member read it, with grouping and comparison defaults', async () => {
    const res = await request(app).get(`/v1/stores/${store}/business-performance/money?days=14`).set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith(store, expect.objectContaining({ days: 14, groupBy: 'day', compare: true }));
  });

  it('passes grouping and a switched-off comparison through, and rejects bad input', async () => {
    const auth = `Bearer ${await token(store)}`;
    const ok = await request(app).get(`/v1/stores/${store}/business-performance/money?from=2026-03-01&to=2026-03-31&groupBy=week&compare=false`).set('authorization', auth);
    expect(ok.status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith(store, expect.objectContaining({ from: '2026-03-01', to: '2026-03-31', groupBy: 'week', compare: false }));
    for (const query of ['groupBy=year', 'compare=maybe', 'from=2026-03-01', 'days=0']) {
      expect((await request(app).get(`/v1/stores/${store}/business-performance/money?${query}`).set('authorization', auth)).status).toBe(400);
    }
  });
});
