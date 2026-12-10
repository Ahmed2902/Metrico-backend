import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { app } from '../../../src/app.js';
import { AppError } from '../../../src/errors/app-error.js';
import { bostaWebhookService } from '../../../src/modules/bosta/index.js';
import { reportLinkService } from '../../../src/modules/report-links/index.js';
import { reportScheduleService } from '../../../src/modules/report-schedules/index.js';

const storeId = 'e3a4529d-c72f-42c0-af41-e758cdda0ffd';

describe('Bosta routes are mounted', () => {
  it.each([
    ['get', `/v1/stores/${storeId}/integrations/bosta/status`],
    ['post', `/v1/stores/${storeId}/integrations/bosta/connect`],
    ['post', `/v1/stores/${storeId}/integrations/bosta/webhook/rotate`],
    ['post', `/v1/stores/${storeId}/integrations/bosta/sync`],
    ['post', `/v1/stores/${storeId}/integrations/bosta/history-import`],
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
    ['get', `/v1/stores/${storeId}/report-links`],
    ['post', `/v1/stores/${storeId}/report-links`],
    ['post', `/v1/stores/${storeId}/report-links/e3a4529d-c72f-42c0-af41-e758cdda0ffd/revoke`],
    ['get', `/v1/stores/${storeId}/report-links/e3a4529d-c72f-42c0-af41-e758cdda0ffd/access`],
    ['get', `/v1/stores/${storeId}/report-schedules`],
    ['post', `/v1/stores/${storeId}/report-schedules`],
    ['patch', `/v1/stores/${storeId}/report-schedules/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['delete', `/v1/stores/${storeId}/report-schedules/e3a4529d-c72f-42c0-af41-e758cdda0ffd`],
    ['post', `/v1/stores/${storeId}/report-schedules/e3a4529d-c72f-42c0-af41-e758cdda0ffd/run`],
    ['get', `/v1/stores/${storeId}/report-schedules/e3a4529d-c72f-42c0-af41-e758cdda0ffd/deliveries`],
    ['get', `/v1/stores/${storeId}/ai-connections`],
    ['delete', `/v1/stores/${storeId}/ai-connections/abcdefgh`],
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

  it('the public report link needs no session, hides every reason for a 404, and is never cached or indexed', async () => {
    vi.spyOn(reportLinkService, 'publicRead').mockRejectedValue(new AppError('This link is not available', 404, 'REPORT_LINK_NOT_FOUND'));
    const missing = await request(app).get('/v1/public/reports/' + 'a'.repeat(43)).set('cf-ipcountry', 'EG');
    expect(missing.status).toBe(404);
    expect(reportLinkService.publicRead).toHaveBeenCalledWith('a'.repeat(43), 'EG');
    vi.spyOn(reportLinkService, 'publicRead').mockResolvedValue({ report: { title: 'x' } } as never);
    const ok = await request(app).get('/v1/public/reports/' + 'b'.repeat(43));
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.headers['x-robots-tag']).toContain('noindex');
    expect(ok.headers['referrer-policy']).toBe('no-referrer');
  });

  it('the report email unsubscribe is a public POST (a GET must not unsubscribe, mail scanners open links)', async () => {
    const unsubscribe = vi.spyOn(reportScheduleService, 'unsubscribe').mockResolvedValue({ unsubscribed: true });
    const get = await request(app).get('/v1/public/report-schedules/unsubscribe/abc');
    expect(get.status).toBe(404);
    expect(unsubscribe).not.toHaveBeenCalled();
    const post = await request(app).post('/v1/public/report-schedules/unsubscribe/abc');
    expect(post.status).toBe(200);
    expect(unsubscribe).toHaveBeenCalledWith('abc');
  });

  it('maps a rejected webhook to its status code', async () => {
    vi.spyOn(bostaWebhookService, 'receive').mockRejectedValue(
      new AppError('Invalid webhook credentials', 401, 'WEBHOOK_UNAUTHORIZED'),
    );
    const response = await request(app).post('/v1/integrations/bosta/webhooks/tok').send({});
    expect(response.status).toBe(401);
  });
});
