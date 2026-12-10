import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
const providers = vi.hoisted(() => ({ meta: vi.fn(), tiktok: vi.fn() }));
vi.mock('../../../src/modules/meta/meta.service.js', async (original) => ({
  ...(await original()),
  metaService: { getStatus: providers.meta },
}));
vi.mock('../../../src/modules/tiktok/tiktok.service.js', async (original) => ({
  ...(await original()),
  tiktokService: { getStatus: providers.tiktok },
}));
import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
beforeEach(() => {
  vi.clearAllMocks();
  providers.meta.mockResolvedValue({ connected: false });
  providers.tiktok.mockResolvedValue({ status: 'DISCONNECTED' });
});
it.each(['meta', 'tiktok'] as const)(
  'mounts %s status without paid access but requires membership in that exact store',
  async (provider) => {
    const storeId = randomUUID();
    const token = await issueAccessToken(randomUUID(), [{ storeId, role: 'ANALYST' }]);
    const url = `/v1/stores/${storeId}/integrations/${provider}/status`;
    expect((await request(app).get(url)).status).toBe(401);
    expect((await request(app).get(url).set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect(providers[provider]).toHaveBeenCalledWith(storeId);
    const other = await issueAccessToken(randomUUID(), [{ storeId: randomUUID(), role: 'OWNER' }]);
    expect((await request(app).get(url).set('Authorization', `Bearer ${other}`)).status).toBe(404);
    expect(providers[provider]).toHaveBeenCalledTimes(1);
  },
);

it('mounts native conversion delivery endpoints at the frontend URL', async () => {
  const storeId = randomUUID();
  for (const route of [
    `/v1/stores/${storeId}/conversion-delivery/destinations`,
    `/v1/stores/${storeId}/conversion-delivery/deliveries`,
    `/v1/stores/${storeId}/conversion-delivery/signal-health`,
    `/v1/stores/${storeId}/attribution/destinations`,
  ]) {
    // Route-level authorization returns 401; a missing mount returns 404.
    expect((await request(app).get(route)).status).toBe(401);
  }
});
