import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';

// This is intentionally an opt-in Make Credential Requests experiment, not
// direct Meta OAuth. It must never authorize a merchant on the shared test
// Facebook connection or attach their data to another Shopify store.
export const merchantPocInput = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
}).strict();

const requestIdSchema = z.string().uuid();
const receiptSchema = z.object({
  v: z.literal(1),
  storeId: z.string().uuid(),
  requestId: requestIdSchema,
  expires: z.number().int().positive(),
}).strict();
const ALLOWED_STATUSES = new Set([
  'authorized', 'declined', 'incomplete', 'invalid', 'partially_authorized', 'pending',
]);

function configured(storeId: string) {
  const allowed = Boolean(env.MAKE_HTTP_POC_STORE_ID && storeId === env.MAKE_HTTP_POC_STORE_ID);
  return allowed && Boolean(env.MAKE_MERCHANT_POC_TEAM_ID && env.MAKE_MERCHANT_POC_API_TOKEN);
}

function assertConfigured(storeId: string) {
  if (!configured(storeId)) {
    throw new AppError(
      'The separate-merchant Make authorization test is not configured for this development store.',
      404,
      'MAKE_MERCHANT_POC_DISABLED',
    );
  }
  return {
    teamId: env.MAKE_MERCHANT_POC_TEAM_ID!,
    token: env.MAKE_MERCHANT_POC_API_TOKEN!,
  };
}

function signReceipt(storeId: string, requestId: string) {
  const body = Buffer.from(JSON.stringify({
    v: 1, storeId, requestId, expires: Date.now() + 24 * 60 * 60 * 1_000,
  })).toString('base64url');
  const sig = createHmac('sha256', env.JWT_ACCESS_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}

function verifyReceipt(storeId: string, receipt: string) {
  if (receipt.length > 1024) throw new AppError('Invalid Make request receipt.', 400, 'MAKE_POC_RECEIPT');
  const [body, provided, extra] = receipt.split('.');
  if (!body || !provided || extra) throw new AppError('Invalid Make request receipt.', 400, 'MAKE_POC_RECEIPT');
  const expected = createHmac('sha256', env.JWT_ACCESS_SECRET).update(body).digest();
  const actual = Buffer.from(provided, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
    throw new AppError('Invalid Make request receipt.', 400, 'MAKE_POC_RECEIPT');
  }
  let parsed: z.infer<typeof receiptSchema>;
  try {
    parsed = receiptSchema.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
  } catch {
    throw new AppError('Invalid Make request receipt.', 400, 'MAKE_POC_RECEIPT');
  }
  if (parsed.storeId !== storeId || parsed.expires < Date.now()) {
    throw new AppError('This Make request receipt has expired or belongs to another store.', 403, 'MAKE_POC_RECEIPT_SCOPE');
  }
  return parsed.requestId;
}

async function makeRequest(path: string, token: string, request: typeof fetch, payload?: object) {
  let response: Response;
  try {
    response = await request('https://eu1.make.com/api/v2' + path, {
      method: payload ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: 'Token ' + token,
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
  } catch {
    throw new AppError(
      'Make could not be reached. Check its API access and try again.',
      502,
      'MAKE_MERCHANT_POC_UNREACHABLE',
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) {
      throw new AppError(
        'Make denied the credential request. This feature requires approved Make Partner or Enterprise access and an authorized API token.',
        403,
        'MAKE_CREDENTIAL_REQUESTS_UNAVAILABLE',
      );
    }
    throw new AppError(
      'Make rejected the credential request. Check the Make API token, team and Facebook Insights module.',
      502,
      'MAKE_CREDENTIAL_REQUEST_REJECTED',
    );
  }

  const reader = response.body?.getReader();
  if (!reader) throw new AppError('Make returned no result.', 502, 'MAKE_MERCHANT_POC_EMPTY');
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 128_000) {
        await reader.cancel();
        throw new Error('oversized');
      }
      chunks.push(value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid JSON');
    return value as Record<string, unknown>;
  } catch {
    throw new AppError('Make returned an invalid response.', 502, 'MAKE_MERCHANT_POC_RESPONSE');
  }
}

function safeRequestStatus(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError('Make returned no credential request status.', 502, 'MAKE_POC_STATUS_RESPONSE');
  }
  const status = (value as Record<string, unknown>).status;
  if (typeof status !== 'string' || !ALLOWED_STATUSES.has(status)) {
    throw new AppError('Make returned an unknown credential request status.', 502, 'MAKE_POC_STATUS_RESPONSE');
  }
  return status;
}

export const makeMerchantPocService = {
  status(storeId: string) {
    return {
      configured: configured(storeId),
      method: 'MAKE_CREDENTIAL_REQUESTS' as const,
      requiresMakeLogin: true,
      needsPartnerOrEnterprise: true,
      attachesToMetrico: false,
    };
  },

  async create(storeId: string, input: z.infer<typeof merchantPocInput>, request: typeof fetch = fetch) {
    const { teamId, token } = assertConfigured(storeId);
    const result = await makeRequest('/credential-requests/requests/v2', token, request, {
      teamId,
      name: 'Metrico Meta Insights – isolated authorization test',
      description: 'Authorize your own Facebook Ads Insights account in Make for a one-time integration experiment. This does not connect Meta directly to Metrico.',
      credentials: [{
        appName: 'facebook-insights',
        appModules: ['GetAdAccountInsights'],
        appVersion: 1,
      }],
      provider: { newUser: { name: input.name, email: input.email } },
    });

    const details = result.request;
    if (!details || typeof details !== 'object' || Array.isArray(details)) {
      throw new AppError('Make did not return a credential request.', 502, 'MAKE_POC_CREATE_RESPONSE');
    }
    const requestId = requestIdSchema.safeParse((details as Record<string, unknown>).id);
    const uri = result.publicUri;
    if (!requestId.success || typeof uri !== 'string') {
      throw new AppError('Make did not return a valid request link.', 502, 'MAKE_POC_CREATE_RESPONSE');
    }
    const url = new URL(uri);
    if (
      url.protocol !== 'https:' || url.hostname !== 'eu1.make.com' ||
      url.username || url.password || url.hash ||
      !(/^\/credence\//.test(url.pathname) || /^\/credential-requests\//.test(url.pathname))
    ) {
      throw new AppError('Make returned an untrusted authorization URL.', 502, 'MAKE_POC_CREATE_RESPONSE');
    }
    return {
      receipt: signReceipt(storeId, requestId.data),
      authorizationUrl: url.toString(),
      status: 'pending',
      requiresMakeLogin: true,
      attachesToMetrico: false,
      instructions: 'Open the Make invitation, sign in or sign up if asked, then authorize your own Facebook account. Return here to check request status.',
    };
  },

  async check(storeId: string, receipt: string, request: typeof fetch = fetch) {
    const { token } = assertConfigured(storeId);
    const requestId = verifyReceipt(storeId, receipt);
    const result = await makeRequest('/credential-requests/requests/' + requestId, token, request);
    const status = safeRequestStatus(result.request);
    return {
      status,
      authorizedInMake: status === 'authorized',
      connectedToMetrico: false,
      note: status === 'authorized'
        ? 'Make authorized the merchant credential request. Metrico has NOT connected their ad account or switched the reporting scenario.'
        : 'This status reflects the credential request in Make, not a Metrico Meta connection.',
    };
  },
};
