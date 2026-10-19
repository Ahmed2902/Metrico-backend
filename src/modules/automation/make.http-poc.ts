import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';

export type TestAccount = 'A' | 'B';
const normalizeId = (id: string) => id.replace(/^act_/, '');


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

function allowedAccounts(storeId: string) {
  const url = configuration(storeId);
  if (!url) return { A: null, B: null };
  const first = env.MAKE_HTTP_POC_ACCOUNT_A_ID
    ? normalizeId(env.MAKE_HTTP_POC_ACCOUNT_A_ID)
    : null;
  const second = env.MAKE_HTTP_POC_ACCOUNT_B_ID
    ? normalizeId(env.MAKE_HTTP_POC_ACCOUNT_B_ID)
    : null;
  // Fail closed rather than accidentally treating two connection records for
  // the same Facebook ad account as independent merchants.
  return {
    A: first,
    B: second && second !== first ? second : null,
  };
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

function parseReports(
  body: string,
  selected: TestAccount,
  expectedId: string,
): Insight[] {
  let parsed: unknown = JSON.parse(body);
  if (typeof parsed === 'string') parsed = JSON.parse(parsed);
  const envelope = asObject(parsed);
  if (envelope.selected !== selected) throw new Error('Make returned the wrong account selector');
  const declaredId = stringOrNull(envelope.accountId);
  if (!declaredId || normalizeId(declaredId) !== expectedId) {
    throw new Error('Make returned the wrong Meta ad account');
  }
  let reports: unknown = envelope.reports;
  if (typeof reports === 'string') reports = JSON.parse(reports);
  if (!Array.isArray(reports) || reports.length > 100) throw new Error('invalid report array');
  return reports.map((entry) => {
    const report = asObject(asObject(entry).report ?? entry);
    const reportedId = stringOrNull(report.account_id);
    if (!reportedId || normalizeId(reportedId) !== expectedId) {
      throw new Error('Meta report does not belong to selected ad account');
    }
    return {
      dateStart: stringOrNull(report.date_start),
      dateStop: stringOrNull(report.date_stop),
      accountId: reportedId,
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
    const accounts = allowedAccounts(storeId);
    return {
      available: Boolean(configuration(storeId)),
      mode: 'TWO_FIXED_META_TEST_CONNECTIONS' as const,
      persistsData: false,
      merchantOAuth: false,
      accounts: {
        A: { ready: Boolean(accounts.A), accountId: accounts.A },
        B: { ready: Boolean(accounts.B), accountId: accounts.B },
      },
    };
  },

  async run(storeId: string, selected: TestAccount, request: typeof fetch = fetch) {
    const url = configuration(storeId);
    if (!url) {
      throw new AppError('Make HTTP test is unavailable for this store.', 404, 'MAKE_HTTP_POC_DISABLED');
    }
    const expectedId = allowedAccounts(storeId)[selected];
    if (!expectedId) {
      throw new AppError(
        'The selected Meta test account is not configured or is the same as the other account.',
        409,
        'MAKE_HTTP_POC_ACCOUNT_UNAVAILABLE',
      );
    }
    let response: Response;
    try {
      response = await request(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: selected }),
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
        'Make rejected the HTTP request. Check the selected account branch and scenario execution.',
        502,
        'MAKE_HTTP_POC_REJECTED',
      );
    }
    let insights: Insight[];
    try {
      insights = parseReports(await readBounded(response), selected, expectedId);
    } catch {
      throw new AppError(
        'Make returned invalid reporting data or the wrong Meta ad account.',
        502,
        'MAKE_HTTP_POC_ACCOUNT_MISMATCH',
      );
    }
    return {
      mode: 'TWO_FIXED_META_TEST_CONNECTIONS' as const,
      selected,
      accountId: expectedId,
      verifiedWithRows: insights.length > 0,
      merchantOAuth: false,
      persistsData: false,
      fetchedAt: new Date().toISOString(),
      count: insights.length,
      limitedTo: 100,
      insights,
      note: insights.length
        ? 'Each returned Meta row matched the selected test ad account. This proves fixed-branch account routing, not merchant self-service onboarding.'
        : 'Make returned no ad rows for yesterday. The branch identified its configured ad account, but an empty report cannot independently prove Meta reporting.',
    };
  },
};
