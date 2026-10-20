import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors/app-error.js';

export const windsorAccountId = z
  .string()
  .regex(/^(?:act_)?\d{1,30}$/)
  .transform((v) => v.replace(/^act_/, ''));
export const windsorAccount = z.object({ id: windsorAccountId, name: z.string().max(300) });
export type WindsorAccount = z.infer<typeof windsorAccount>;
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const invalid = () =>
  new AppError(
    'Windsor returned an unsupported response. No connection or reports were accepted.',
    502,
    'WINDSOR_RESPONSE_INVALID',
  );

export function parseAuthorization(value: unknown) {
  const body = record(value);
  const candidate =
    typeof value === 'string'
      ? value
      : (body.url ?? body.authorization_url ?? body.co_user_url ?? body.connect_url);
  if (typeof candidate !== 'string') throw invalid();
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw invalid();
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'onboard.windsor.ai' ||
    url.port ||
    url.username ||
    url.password
  )
    throw invalid();
  const token = url.searchParams.get('access_token') ?? body.access_token;
  // Never infer a merchant from the global list or from an account-list difference.
  if (
    typeof token !== 'string' ||
    token.length < 16 ||
    token.length > 4096 ||
    /\s/.test(token) ||
    [...token].some((c) => c.charCodeAt(0) < 32)
  )
    throw invalid();
  return { url: url.toString(), token };
}

function linkedRows(value: unknown): unknown[] {
  const body = record(value);
  const rows = Array.isArray(value) ? value : (body.data ?? body.accounts ?? body.result);
  if (!Array.isArray(rows) || rows.length > 1000) throw invalid();
  return rows;
}

const linkMismatch = () =>
  new AppError(
    'Windsor could not prove which authorization link owns these accounts. Reconnect using a new link.',
    409,
    'WINDSOR_LINK_MISMATCH',
  );

export function parseLinkedAccounts(
  value: unknown,
  token: string,
  filteredScopeVerified = false,
): WindsorAccount[] {
  const rows = linkedRows(value);
  const accounts = new Map<string, WindsorAccount>();
  for (const item of rows) {
    const row = record(item);
    const missingToken = row.access_token === undefined || row.access_token === null;
    if (missingToken ? !filteredScopeVerified : row.access_token !== token) throw linkMismatch();
    if (!['facebook', 'facebook_ads'].includes(String(row.datasource ?? row.ds_id))) continue;
    const parsed = windsorAccount.safeParse({
      id: row.account_id,
      name: row.account_name ?? row.name ?? row.account_id,
    });
    if (!parsed.success) throw invalid();
    accounts.set(parsed.data.id, parsed.data);
  }
  return [...accounts.values()];
}

// Both hosts and all paths are fixed; no merchant-supplied URL or redirect is fetched.
export class WindsorClient {
  constructor(
    private readonly apiKey: string,
    private readonly request: typeof fetch = fetch,
  ) {}
  private async call(
    host: 'onboard' | 'connectors',
    path: string,
    params: Record<string, string> = {},
  ) {
    const url = new URL(path, `https://${host}.windsor.ai`);
    for (const [key, value] of Object.entries({ ...params, api_key: this.apiKey }))
      url.searchParams.set(key, value);
    let response: Response;
    try {
      response = await this.request(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(35_000),
        headers: { Accept: 'application/json' },
      });
    } catch {
      throw new AppError(
        'Windsor did not respond. Retry later; no reports were changed.',
        502,
        'WINDSOR_UNAVAILABLE',
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new AppError(
        response.status === 429
          ? 'Windsor is rate limited. Try again later.'
          : 'Windsor rejected the request. Check the backend Windsor API key and subscription.',
        response.status === 429 ? 429 : 502,
        response.status === 429 ? 'WINDSOR_RATE_LIMITED' : 'WINDSOR_ACCESS_FAILED',
      );
    }
    const reader = response.body?.getReader();
    if (!reader) throw invalid();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.length;
        if (bytes > 8_000_000) {
          await reader.cancel();
          throw invalid();
        }
        chunks.push(part.value);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        value = text.trim();
      }
      if (record(value).error) throw invalid();
      return value;
    } catch {
      throw invalid();
    }
  }
  async authorize() {
    return parseAuthorization(
      await this.call('onboard', '/api/team/generate-co-user-url/', {
        allowed_sources: 'facebook',
      }),
    );
  }
  async linkedAccounts(token: string) {
    const path = '/api/team/co-user-linked-accounts/';
    const response = await this.call('onboard', path, { access_token: token });
    const rows = linkedRows(response);
    // Windsor's documented access_token filter is authoritative; older account
    // records may omit the echoed token and expose co_user_member_name instead.
    // Never use that display name as identity. Before accepting omitted echoes,
    // verify an unrelated random token returns no rows, catching ignored filters
    // and accidental global-list responses. No extra call for empty/exact echoes.
    const missingEcho = rows.some((row) => record(row).access_token == null);
    if (!missingEcho) return parseLinkedAccounts(response, token);
    // Explicit mismatches must fail before making another provider request.
    parseLinkedAccounts(response, token, true);
    const probe = await this.call('onboard', path, {
      access_token: randomBytes(32).toString('hex'),
    });
    if (linkedRows(probe).length !== 0) throw linkMismatch();
    return parseLinkedAccounts(response, token, true);
  }
  async report(accountId: string, fields: string[], from: string, to: string) {
    const response = record(
      await this.call('connectors', '/facebook', {
        select_accounts: windsorAccountId.parse(accountId),
        fields: fields.join(','),
        date_from: from,
        date_to: to,
        _max_rows: '10001',
        _renderer: 'json',
      }),
    );
    if (response.status === 'pending')
      throw new AppError(
        'Windsor is preparing the report. Retry later.',
        409,
        'WINDSOR_REPORT_PENDING',
      );
    if (
      !Array.isArray(response.data) ||
      response.data.length >= 10001 ||
      Number(response.total_rows ?? 0) > response.data.length ||
      response.next ||
      response.next_page ||
      response.truncated
    )
      throw invalid();
    return response.data;
  }
}
