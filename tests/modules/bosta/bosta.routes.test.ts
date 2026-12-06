import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { app } from '../../../src/app.js';
import { AppError } from '../../../src/errors/app-error.js';
import { bostaWebhookService } from '../../../src/modules/bosta/index.js';

const storeId = 'e3a4529d-c72f-42c0-af41-e758cdda0ffd';

describe('Bosta routes are mounted', () => {
  it.each([
    ['get', `/v1/stores/${storeId}/integrations/bosta/status`],
    ['post', `/v1/stores/${storeId}/integrations/bosta/connect`],
    ['post', `/v1/stores/${storeId}/integrations/bosta/webhook/rotate`],
    ['post', `/v1/stores/${storeId}/integrations/bosta/sync`],
    ['get', `/v1/stores/${storeId}/delivery/overview`],
    ['get', `/v1/stores/${storeId}/delivery/mode`],
    ['get', `/v1/stores/${storeId}/shipments/health`],
    ['get', `/v1/stores/${storeId}/data-quality`],
    ['get', `/v1/stores/${storeId}/reports`],
    ['get', `/v1/stores/${storeId}/reports/readiness`],
    ['post', `/v1/stores/${storeId}/reports`],
    ['get', `/v1/stores/${storeId}/reports/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['post', `/v1/stores/${storeId}/reports/e3a4529d-c72f-42c0-af41-e758cdda0ffd/corrections`],
    ['get', `/v1/stores/${storeId}/exports/orders`],
    ['get', `/v1/stores/${storeId}/exports/products?format=xlsx`],
    ['get', `/v1/stores/${storeId}/exports/reports/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['get', `/v1/stores/${storeId}/saved-views`],
    ['post', `/v1/stores/${storeId}/saved-views`],
    ['get', `/v1/stores/${storeId}/saved-views/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['patch', `/v1/stores/${storeId}/saved-views/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['delete', `/v1/stores/${storeId}/saved-views/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['get', `/v1/stores/${storeId}/shipments/unmatched`],
    ['get', `/v1/stores/${storeId}/shipments/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['get', `/v1/stores/${storeId}/orders/e3a4529d-c72f-42c0-af41-e758cdda0ffd/detail`],
    ['get', `/v1/stores/${storeId}/shipments/orders/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['post', `/v1/stores/${storeId}/shipments/e3a4529d-c72f-42c0-af41-e758cdda0ffd/link`],
    ['post', `/v1/stores/${storeId}/shipments/e3a4529d-c72f-42c0-af41-e758cdda0ffd/unlink`],
    ['post', `/v1/stores/${storeId}/integrations/bosta/disconnect`],
  ] as const)('%s %s needs a session instead of returning NOT_FOUND', async (method, path) => {
    const response = await request(app)[method](path);
    expect(response.status).toBe(401);
  });

  it('the webhook endpoint is public and hands the path token, header secret and body to the service', async () => {
    const receive = vi
      .spyOn(bostaWebhookService, 'receive')
      .mockResolvedValue({ accepted: true, duplicate: false, deliveryId: 'd1' });
    const response = await request(app)
      .post('/v1/integrations/bosta/webhooks/tok-123')
      .set('x-metrico-webhook-key', 'the-secret')
      .send({ _id: 'a', state: 45, timeStamp: 1 });
    expect(response.status).toBe(200);
    expect(receive).toHaveBeenCalledWith({
      token: 'tok-123',
      secret: 'the-secret',
      body: { _id: 'a', state: 45, timeStamp: 1 },
    });
  });

  it('maps a rejected webhook to its status code', async () => {
    vi.spyOn(bostaWebhookService, 'receive').mockRejectedValue(
      new AppError('Invalid webhook credentials', 401, 'WEBHOOK_UNAUTHORIZED'),
    );
    const response = await request(app).post('/v1/integrations/bosta/webhooks/tok').send({});
    expect(response.status).toBe(401);
  });
});
