#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function recoveryCheckConfig(settings) {
  const base = new URL(settings.RECOVERY_BASE_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (
    (base.protocol !== 'https:' && !(local && base.protocol === 'http:')) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== '/'
  )
    throw new Error(
      'RECOVERY_BASE_URL must be a backend origin using HTTPS (HTTP permitted on loopback only)',
    );
  if (!UUID.test(settings.RECOVERY_STORE_ID ?? ''))
    throw new Error('RECOVERY_STORE_ID must be a UUID');
  if (settings.RECOVERY_ORDER_ID && !UUID.test(settings.RECOVERY_ORDER_ID))
    throw new Error('RECOVERY_ORDER_ID must be a UUID');
  if (!settings.RECOVERY_ACCESS_TOKEN || /[\r\n]/.test(settings.RECOVERY_ACCESS_TOKEN))
    throw new Error('RECOVERY_ACCESS_TOKEN is required');
  return {
    origin: base.origin,
    storeId: settings.RECOVERY_STORE_ID,
    token: settings.RECOVERY_ACCESS_TOKEN,
    orderId: settings.RECOVERY_ORDER_ID,
  };
}

async function getJson(fetchImpl, url, token) {
  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`HTTP_${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('EMPTY_RESPONSE');
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 512 * 1024) throw new Error('RESPONSE_TOO_LARGE');
      chunks.push(Buffer.from(part.value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Only reads hidden APIs. Does not configure destinations, enable flags or send events.
export async function runRecoveryCheck(config, fetchImpl = fetch) {
  const prefix = `${config.origin}/v1/stores/${config.storeId}/conversion-delivery/recovery-preview`;
  const endpoints = [
    ['readiness', `${prefix}/readiness`],
    ['reconciliation', `${prefix}/reconciliation`],
  ];
  if (config.orderId) endpoints.push(['order', `${prefix}/orders/${config.orderId}`]);
  const bodies = {},
    errors = [];
  for (const [name, url] of endpoints) {
    try {
      bodies[name] = await getJson(fetchImpl, url, config.token);
    } catch (error) {
      const code = /^HTTP_\d{3}$/.test(error?.message) ? error.message : 'REQUEST_FAILED';
      errors.push({ check: name, code });
    }
  }
  const r = bodies.readiness,
    c = bodies.reconciliation;
  const blockers = [];
  if (errors.length) blockers.push('HIDDEN_API_CHECK_FAILED');
  if (r?.shopify?.connected !== true || r?.shopify?.orderAccess !== true)
    blockers.push('SHOPIFY_ORDER_ACCESS_REQUIRED');
  if (r?.deliveryEnabled !== true) blockers.push('DELIVERY_DISABLED');
  if (r?.recoveryEnabled !== true) blockers.push('RECOVERY_DISABLED');
  if (r?.protectedMatching?.approved !== true)
    blockers.push('PROTECTED_MATCHING_APPROVAL_REQUIRED');
  if (
    !Array.isArray(r?.destinations) ||
    !r.destinations.some((d) => d.active === true && d.credentialConfigured === true)
  )
    blockers.push('DESTINATION_SETUP_REQUIRED');
  if (r?.serverPixels?.ingestionReady !== true)
    blockers.push('INDEPENDENT_SERVER_INGESTION_UNAVAILABLE');
  // API reads cannot establish real-browser behavior, provider matching or attribution.
  blockers.push('LIVE_BROWSER_AND_PROVIDER_VALIDATION_REQUIRED');
  return {
    apiChecksPassed: errors.length === 0,
    fullBlockerRecoveryReady: false,
    errors,
    blockers,
    observed: {
      shopifyConnected: r?.shopify?.connected === true,
      recoveryEnabled: r?.recoveryEnabled === true,
      independentIngestionReady: r?.serverPixels?.ingestionReady === true,
      sampledOrders: Number.isSafeInteger(c?.cohort?.importedOrders)
        ? c.cohort.importedOrders
        : null,
      truncated: c?.cohort?.truncated === true,
      orderPreviewRead: config.orderId ? Boolean(bodies.order) : null,
    },
    interpretation:
      'Read-only configuration and diagnostics. This command does not validate actual customer matching, attribution, browser behavior or enable recovery.',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runRecoveryCheck(recoveryCheckConfig(process.env));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.apiChecksPassed ? 2 : 1;
  } catch {
    // Environment values, API responses and exception text can contain secrets.
    console.error(
      'Recovery check configuration or request failed. Check the documented environment variables.',
    );
    process.exitCode = 1;
  }
}
