import { env } from '../../config/env.js';
import { asRecord, currencyOf, finiteNumber } from './gateway.js';
import { gatewayFee, type GatewayFee } from './gateway-fee.js';

export type PaymobErrorKind = 'INVALID_KEY' | 'NOT_FOUND' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'UNEXPECTED';
/** Carries a kind only. Never the key, the token, the URL or Paymob's answer. */
export class PaymobApiError extends Error {
  constructor(public readonly kind: PaymobErrorKind) {
    super(`Paymob request failed: ${kind}`);
    this.name = 'PaymobApiError';
  }
}

export interface PaymobTransactionFee {
  amount: number | null;
  currencyCode: string | null;
  fee: GatewayFee | null;
  /** The day Paymob put on the payout, once it says the payment is settled. */
  settledAt: Date | null;
}

const TIMEOUT_MS = 15_000;

/**
 * Reads what Paymob took from a payment: its webhook does not say. Built from Paymob's documentation (transaction inquiry) and not run
 * against a live account. An answer may hold customer and card details: only the money fields below are read, and nothing else leaves here.
 */
export class PaymobClient {
  constructor(
    private readonly baseUrl: string = env.PAYMOB_API_BASE_URL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!baseUrl.startsWith('https://')) throw new Error('The Paymob API base URL must use https');
  }

  private async send(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, '')}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new PaymobApiError('UNAVAILABLE');
    }
    if (response.status === 401 || response.status === 403) throw new PaymobApiError('INVALID_KEY');
    if (response.status === 404) throw new PaymobApiError('NOT_FOUND');
    if (response.status === 429) throw new PaymobApiError('RATE_LIMITED');
    if (response.status >= 500) throw new PaymobApiError('UNAVAILABLE');
    if (!response.ok) throw new PaymobApiError('UNEXPECTED');
    const body = asRecord(await response.json().catch(() => null));
    if (!body) throw new PaymobApiError('UNEXPECTED');
    return body;
  }

  /** A token that lives about an hour. Getting one is also how a key is checked. */
  async token(apiKey: string): Promise<string> {
    const { token } = await this.send('/api/auth/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ api_key: apiKey }) });
    if (typeof token !== 'string' || token === '') throw new PaymobApiError('UNEXPECTED');
    return token;
  }

  async transactionFee(token: string, transactionId: string): Promise<PaymobTransactionFee> {
    const body = await this.send(`/api/acceptance/transactions/${encodeURIComponent(transactionId)}`, { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    // Never put another payment's fee on this one.
    if (String(body.id) !== transactionId) throw new PaymobApiError('UNEXPECTED');
    const major = (value: unknown) => {
      const cents = finiteNumber(value);
      return cents === null ? null : cents / 100;
    };
    const amount = major(body.amount_cents);
    const fee = gatewayFee(amount, { fee: major(body.accept_fees_cents_int), vat: major(body.vat_cents_int), settled: major(body.settlement_amount_cents_int) });
    const settledAt = body.is_settled === true && typeof body.value_date === 'string' ? new Date(body.value_date) : null;
    return {
      amount,
      currencyCode: currencyOf(body.currency),
      // Before it is worked out Paymob answers 0, which is not a price.
      fee: fee && (fee.feeAmount > 0 || body.is_settled === true) ? fee : null,
      settledAt: settledAt && !Number.isNaN(settledAt.getTime()) ? settledAt : null,
    };
  }
}

export const paymobClient = new PaymobClient();
