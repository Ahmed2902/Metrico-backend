import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';

type Insight = {
  dateStart: string | null;
  dateStop: string | null;
  accountId: string | null;
  accountCurrency: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adsetId: string | null;
  adsetName: string | null;
  adId: string | null;
  adName: string | null;
  spend: string | null;
  impressions: string | null;
  clicks: string | null;
  ctr: string | null;
  cpc: string | null;
  cpm: string | null;
  purchaseRoas: unknown;
};

const asObject = (input: unknown): Record<string, unknown> =>
  input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
const stringOrNull = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : null;

function configuration(storeId: string): URL | null {
  // This proof of concept MUST never run one merchant's Meta connection for
  // another merchant. It is explicitly scoped to our test Shopify store.
  if (!env.MAKE_HTTP_POC_STORE_ID || storeId !== env.MAKE_HTTP_POC_STORE_ID) return null;
  if (!env.MAKE_HTTP_POC_WEBHOOK_URL) return null;
  const url = new URL(env.MAKE_HTTP_POC_WEBHOOK_URL);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'hook.eu1.make.com' ||
    !/^\/[A-Za-z0-9_-]{20,}$/.test(url.pathname) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new AppError('Make HTTP test webhook configuration is invalid.', 503, 'MAKE_HTTP_POC_CONFIG');
  }
  return url;
}

async function readBounded(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('empty response');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 1_000_000) {
      await reader.cancel();
      throw new Error('response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseReports(body: string): Insight[] {
  let parsed: unknown = JSON.parse(body);
  // Make's Webhook response can serialize an aggregated array as a JSON string.
  if (typeof parsed === 'string') parsed = JSON.parse(parsed);
  if (!Array.isArray(parsed) || parsed.length > 100) throw new Error('unexpected reports shape');
  return parsed.map((entry) => {
    const report = asObject(asObject(entry).report ?? entry);
    if (!Object.keys(report).length) throw new Error('invalid report');
    return {
      dateStart: stringOrNull(report.date_start),
      dateStop: stringOrNull(report.date_stop),
      accountId: stringOrNull(report.account_id),
      accountCurrency: stringOrNull(report.account_currency),
      campaignId: stringOrNull(report.campaign_id),
      campaignName: stringOrNull(report.campaign_name),
      adsetId: stringOrNull(report.adset_id),
      adsetName: stringOrNull(report.adset_name),
      adId: stringOrNull(report.ad_id),
      adName: stringOrNull(report.ad_name),
      spend: stringOrNull(report.spend),
      impressions: stringOrNull(report.impressions),
      clicks: stringOrNull(report.clicks),
      ctr: stringOrNull(report.ctr),
      cpc: stringOrNull(report.cpc),
      cpm: stringOrNull(report.cpm),
      purchaseRoas: report.purchase_roas ?? null,
    };
  });
}

export const makeHttpPocService = {
  status(storeId: string) {
    return {
      available: Boolean(configuration(storeId)),
      mode: 'EXISTING_META_TEST_CONNECTION' as const,
      persistsData: false,
      merchantOAuth: false,
    };
  },

  async run(storeId: string, request: typeof fetch = fetch) {
    const url = configuration(storeId);
    if (!url) throw new AppError('Make HTTP test is unavailable for this store.', 404, 'MAKE_HTTP_POC_DISABLED');

    let response: Response;
    try {
      response = await request(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: '{}', // Never accept user-supplied account ids or arbitrary payloads.
        signal: AbortSignal.timeout(25_000),
      });
    } catch {
      throw new AppError(
        'Make could not be reached or timed out. Check that the HTTP scenario is active.',
        502,
        'MAKE_HTTP_POC_UNREACHABLE',
      );
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new AppError(
        'Make rejected the HTTP request. Check the scenario execution history.',
        502,
        'MAKE_HTTP_POC_REJECTED',
      );
    }

    let insights: Insight[];
    try {
      insights = parseReports(await readBounded(response));
    } catch {
      throw new AppError(
        'Make did not return a valid JSON Insights array. Check the webhook response module.',
        502,
        'MAKE_HTTP_POC_BAD_RESPONSE',
      );
    }
    return {
      mode: 'EXISTING_META_TEST_CONNECTION' as const,
      merchantOAuth: false,
      persistsData: false,
      fetchedAt: new Date().toISOString(),
      count: insights.length,
      limitedTo: 100,
      insights,
      note: 'This reads the Meta account authorized in the Make scenario. It does not connect a new merchant or import metrics into Metrico.',
    };
  },
};
