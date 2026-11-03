import assert from 'node:assert/strict';
import test from 'node:test';
import { recoveryCheckConfig, runRecoveryCheck } from './recovery-readiness.mjs';
const settings = {
  RECOVERY_BASE_URL: 'https://api.example.test',
  RECOVERY_STORE_ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  RECOVERY_ACCESS_TOKEN: 'never-return-token',
  RECOVERY_ORDER_ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
};
test('only accepts a bounded origin and exact IDs; never accepts embedded credentials', () => {
  assert.equal(recoveryCheckConfig(settings).origin, settings.RECOVERY_BASE_URL);
  for (const override of [
    { RECOVERY_BASE_URL: 'http://api.example.test' },
    { RECOVERY_BASE_URL: 'https://secret@api.example.test' },
    { RECOVERY_BASE_URL: 'https://api.example.test/?token=secret' },
    { RECOVERY_BASE_URL: 'https://api.example.test/path' },
    { RECOVERY_STORE_ID: '../other-store' },
    { RECOVERY_ORDER_ID: '../order' },
    { RECOVERY_ACCESS_TOKEN: 'bad\ntoken' },
  ])
    assert.throws(() => recoveryCheckConfig({ ...settings, ...override }));
});
test('reads only the three selected endpoints and keeps configuration evidence distinct from live validation', async () => {
  const requests = [];
  const result = await runRecoveryCheck(recoveryCheckConfig(settings), async (url, options) => {
    requests.push({ url, options });
    return Response.json(
      url.endsWith('/readiness')
        ? {
            shopify: { connected: true, orderAccess: true },
            deliveryEnabled: true,
            recoveryEnabled: true,
            protectedMatching: { approved: true },
            destinations: [{ active: true, credentialConfigured: true }],
            serverPixels: { ingestionReady: true },
            secret: 'never-return-secret',
          }
        : { cohort: { importedOrders: 12, truncated: true }, customer: 'never-return-customer' },
    );
  });
  assert.equal(requests.length, 3);
  assert(
    requests.every(
      ({ url, options }) =>
        url.startsWith(
          settings.RECOVERY_BASE_URL + '/v1/stores/' + settings.RECOVERY_STORE_ID + '/',
        ) &&
        options.method === 'GET' &&
        options.redirect === 'error',
    ),
  );
  assert(
    requests.every(
      ({ options }) => options.headers.authorization === 'Bearer ' + settings.RECOVERY_ACCESS_TOKEN,
    ),
  );
  assert.deepEqual(result.blockers, ['LIVE_BROWSER_AND_PROVIDER_VALIDATION_REQUIRED']);
  assert.equal(result.fullBlockerRecoveryReady, false);
  assert.equal(result.observed.sampledOrders, 12);
  assert.equal(result.observed.truncated, true);
  assert(!JSON.stringify(result).includes('never-return'));
});
test('reports defaults as blocked and omits the optional order request', async () => {
  let requests = 0;
  const result = await runRecoveryCheck(
    recoveryCheckConfig({ ...settings, RECOVERY_ORDER_ID: '' }),
    async () => {
      requests++;
      return Response.json({});
    },
  );
  assert.equal(requests, 2);
  assert(result.blockers.includes('INDEPENDENT_SERVER_INGESTION_UNAVAILABLE'));
  assert(result.blockers.includes('RECOVERY_DISABLED'));
  assert.equal(result.observed.orderPreviewRead, null);
});
test('never echoes external failures or follows redirects with credentials', async () => {
  const result = await runRecoveryCheck(recoveryCheckConfig(settings), async () => {
    throw new Error('never-return-secret');
  });
  assert.equal(result.apiChecksPassed, false);
  assert(result.errors.every((e) => e.code === 'REQUEST_FAILED'));
  assert(!JSON.stringify(result).includes('never-return'));
});
test('reports authorization/missing-route errors without echoing response bodies', async () => {
  const result = await runRecoveryCheck(
    recoveryCheckConfig(settings),
    async () => new Response('never-return-secret', { status: 404 }),
  );
  assert(result.errors.every((e) => e.code === 'HTTP_404'));
  assert(!JSON.stringify(result).includes('never-return'));
});
test('bounds response payloads and sanitizes invalid JSON', async () => {
  for (const body of ['never-return-invalid-json', 'x'.repeat(600 * 1024)]) {
    const result = await runRecoveryCheck(
      recoveryCheckConfig(settings),
      async () => new Response(body),
    );
    assert.equal(result.apiChecksPassed, false);
    assert(result.errors.every((e) => e.code === 'REQUEST_FAILED'));
  }
});
