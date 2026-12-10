import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';
import type * as StorefrontServiceModule from '../../../src/modules/storefront/storefront.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), funnel: vi.fn(), sessions: vi.fn(), session: vi.fn(), attribution: vi.fn() }));

vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive },
}));
vi.mock('../../../src/modules/storefront/storefront.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof StorefrontServiceModule>()),
  storefrontService: { funnel: mocks.funnel, sessions: mocks.sessions, session: mocks.session, attribution: mocks.attribution },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

const token = (storeId: string) => issueAccessToken(randomUUID(), [{ storeId, role: 'MEMBER' }]);
const store = randomUUID();
const base = `/v1/stores/${store}/tracking`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActive.mockResolvedValue({ accessActive: true });
  for (const m of [mocks.funnel, mocks.sessions, mocks.session, mocks.attribution]) m.mockResolvedValue({ contractVersion: '1' });
});

describe('Storefront tracking routes (AHM-236)', () => {
  it('need a session and a store membership', async () => {
    for (const path of ['/funnel', '/sessions', `/sessions/${randomUUID()}`, '/attribution']) {
      expect((await request(app).get(`${base}${path}`)).status).toBe(401);
      const other = await request(app).get(`/v1/stores/${randomUUID()}/tracking${path}`).set('authorization', `Bearer ${await token(store)}`);
      expect(other.status).toBe(404);
    }
    for (const m of [mocks.funnel, mocks.sessions, mocks.session, mocks.attribution]) expect(m).not.toHaveBeenCalled();
  });

  it('pass the query through to the service', async () => {
    const auth = `Bearer ${await token(store)}`;
    expect((await request(app).get(`${base}/funnel?days=14&excludeToday=true`).set('authorization', auth)).status).toBe(200);
    expect(mocks.funnel).toHaveBeenCalledWith(store, expect.objectContaining({ days: '14', excludeToday: 'true' }));
    expect((await request(app).get(`${base}/sessions?channel=PAID_SOCIAL&limit=5`).set('authorization', auth)).status).toBe(200);
    expect(mocks.sessions).toHaveBeenCalledWith(store, expect.objectContaining({ channel: 'PAID_SOCIAL', limit: '5' }));
    expect((await request(app).get(`${base}/attribution?pathLimit=3`).set('authorization', auth)).status).toBe(200);
    expect(mocks.attribution).toHaveBeenCalledWith(store, expect.objectContaining({ pathLimit: '3' }));
  });

  it('read one session by id, and refuse an id that is not a UUID', async () => {
    const auth = `Bearer ${await token(store)}`;
    const id = randomUUID();
    expect((await request(app).get(`${base}/sessions/${id}`).set('authorization', auth)).status).toBe(200);
    expect(mocks.session).toHaveBeenCalledWith(store, id);
    expect((await request(app).get(`${base}/sessions/not-a-uuid`).set('authorization', auth)).status).toBe(400);
  });

  it('are read-only', async () => {
    const res = await request(app).post(`${base}/funnel`).set('authorization', `Bearer ${await token(store)}`);
    expect(res.status).toBe(404);
  });
});
