import cors from 'cors';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { applicationCorsOptions } from '../../src/config/application-cors.js';

function fixture() {
  const app = express();
  app.use(cors(applicationCorsOptions(['https://app.metrico.live', 'https://metrico.live'])));
  app.get('/session', (_req, res) => {
    res.setHeader('X-Shopify-Retry-Invalid-Session-Request', '1');
    res.status(401).json({ error: { code: 'SHOPIFY_SESSION_INVALID' } });
  });
  return app;
}

describe('application CORS', () => {
  for (const origin of ['https://app.metrico.live', 'https://metrico.live']) {
    it(`permits the configured frontend ${origin} and demo preflight`, async () => {
      const response = await request(fixture())
        .options('/session')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'authorization,content-type,x-metrico-data-mode');
      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(origin);
      expect(response.headers['access-control-allow-headers']).toContain('x-metrico-data-mode');
      expect(response.headers['access-control-max-age']).toBe('600');
      expect(response.headers.vary).toContain('Origin');
    });
  }

  it('does not grant CORS access to an unrelated origin or subdomain suffix', async () => {
    for (const origin of ['https://evil.example', 'https://app.metrico.live.evil.example']) {
      const response = await request(fixture()).get('/session').set('Origin', origin);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.status).toBe(401);
    }
  });

  it('preserves authentication failures and exposes the Shopify retry header', async () => {
    const response = await request(fixture())
      .get('/session')
      .set('Origin', 'https://app.metrico.live');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('SHOPIFY_SESSION_INVALID');
    expect(response.headers['access-control-expose-headers']).toContain(
      'X-Shopify-Retry-Invalid-Session-Request',
    );
    expect(response.headers['access-control-expose-headers']).toContain('X-Metrico-Money-Restricted');
  });

  it('supports server proxy requests without an Origin header', async () => {
    expect((await request(fixture()).get('/session')).status).toBe(401);
  });
});
