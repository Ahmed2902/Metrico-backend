import { describe, expect, it, vi } from 'vitest';

import { PaymobApiError, PaymobClient } from '../../../src/modules/payment-gateways/paymob.client.js';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const make = (fetchImpl: typeof fetch) => new PaymobClient('https://accept.example.test', fetchImpl);
const answer = { id: 987, amount_cents: 10_000, currency: 'EGP', accept_fees_cents_int: 250, vat_cents_int: 35, settlement_amount_cents_int: 9715, is_settled: true, value_date: '2026-12-03T00:00:00', billing_data: { phone_number: '01000000000' } };
const fee = async (over: object = {}) => make(vi.fn(async () => json(200, { ...answer, ...over }))).transactionFee('t', '987');

describe('Paymob client', () => {
  it('gets a token with the key in the body, and reads one payment with it', async () => {
    const fetchImpl = vi.fn(async (url: unknown) => (String(url).endsWith('/api/auth/tokens') ? json(201, { token: 'tok', profile: { phones: ['0100'] } }) : json(200, answer)));
    const client = make(fetchImpl as never);
    expect(await client.token('secret-key')).toBe('tok');
    const result = await client.transactionFee('tok', '987');
    const [, read] = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(read![0]).toBe('https://accept.example.test/api/acceptance/transactions/987');
    expect(read![1]).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer tok' } });
    // Money only: nothing about the customer leaves the client.
    expect(result).toEqual({ amount: 100, currencyCode: 'EGP', fee: { feeAmount: 2.85, feeVatAmount: 0.35, settledAmount: 97.15 }, settledAt: new Date('2026-12-03T00:00:00') });
  });

  it('keeps the fee Unknown when the figures do not agree, are missing, or are still 0', async () => {
    expect((await fee({ settlement_amount_cents_int: 9000 })).fee).toBeNull();
    expect((await fee({ accept_fees_cents_int: undefined })).fee).toBeNull();
    expect((await fee({ accept_fees_cents_int: 0, vat_cents_int: 0, settlement_amount_cents_int: 10_000, is_settled: false })).fee).toBeNull();
    expect(await fee({ is_settled: false })).toMatchObject({ fee: { feeAmount: 2.85 }, settledAt: null });
    expect((await fee({ vat_cents_int: undefined, accept_fees_cents_int: 285 })).fee).toEqual({ feeAmount: 2.85, feeVatAmount: null, settledAmount: 97.15 });
  });

  it('refuses the answer about another payment, http, and says only what kind of error it was', async () => {
    await expect(fee({ id: 1 })).rejects.toMatchObject({ kind: 'UNEXPECTED' });
    expect(() => new PaymobClient('http://accept.example.test')).toThrow();
    for (const [status, kind] of [[401, 'INVALID_KEY'], [403, 'INVALID_KEY'], [404, 'NOT_FOUND'], [429, 'RATE_LIMITED'], [502, 'UNAVAILABLE'], [400, 'UNEXPECTED']] as const) {
      const error = await make(vi.fn(async () => json(status, { detail: 'secret-key' }))).token('secret-key').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PaymobApiError);
      expect(error).toMatchObject({ kind });
      expect(String(error)).not.toContain('secret-key');
    }
    await expect(make(vi.fn(async () => { throw new Error('secret-key'); })).token('secret-key')).rejects.toMatchObject({ message: 'Paymob request failed: UNAVAILABLE' });
  });
});
