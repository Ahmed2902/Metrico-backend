import { describe, expect, it } from 'vitest';
import { hmacHex } from '../../../src/modules/payment-gateways/gateway.js';
import { kashier, kashierFee, kashierSignaturePayload } from '../../../src/modules/payment-gateways/kashier.js';
import { paymob, paymobSignaturePayload } from '../../../src/modules/payment-gateways/paymob.js';

// The example in Kashier's webhook guide, with its illustrative key and its published digest.
const KASHIER_DATA = {
  amount: 1,
  channel: 'online | e-commerce',
  currency: 'EGP',
  kashierOrderId: '9ad06b17-755b-4e21-9774-aff3e2726ac9',
  merchantOrderId: '1653481557813',
  method: 'card',
  orderReference: 'TEST-ORD-38855',
  status: 'SUCCESS',
  transactionId: 'TX-249893963',
  transactionResponseCode: '00',
  creationDate: '2022-01-23T10:50:54.261Z',
  signatureKeys: [
    'transactionResponseCode', 'amount', 'channel', 'currency', 'kashierOrderId', 'merchantOrderId',
    'method', 'orderReference', 'status', 'transactionId',
  ],
};
const KASHIER_DIGEST = '9610477b2255b2a8ef84fd89adfaa5f1305ff9c20324205851890f1ea03109f4';
const input = (data: Record<string, unknown>, event = 'pay', signature = KASHIER_DIGEST, secret = '11111') => ({
  body: { event, data },
  query: {},
  headers: { 'x-kashier-signature': signature },
  secret,
});

describe('kashier webhook', () => {
  it('builds the documented signature payload and matches the published digest', () => {
    expect(kashierSignaturePayload(KASHIER_DATA)).toBe(
      'amount=1&channel=online%20%7C%20e-commerce&currency=EGP&kashierOrderId=9ad06b17-755b-4e21-9774-aff3e2726ac9&merchantOrderId=1653481557813&method=card&orderReference=TEST-ORD-38855&status=SUCCESS&transactionId=TX-249893963&transactionResponseCode=00',
    );
    const result = kashier.verifyWebhook(input(KASHIER_DATA));
    expect(result).toMatchObject({
      ok: true,
      transaction: { providerTransactionId: 'TX-249893963', merchantOrderRef: '1653481557813', status: 'PAID', amount: 1, currencyCode: 'EGP' },
    });
  });

  it('rejects a wrong key, a tampered field, and a missing signature', () => {
    expect(kashier.verifyWebhook(input(KASHIER_DATA, 'pay', KASHIER_DIGEST, 'other'))).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(kashier.verifyWebhook(input({ ...KASHIER_DATA, amount: 9999 }))).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(kashier.verifyWebhook({ ...input(KASHIER_DATA), headers: {} })).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(kashier.verifyWebhook(input({ ...KASHIER_DATA, signatureKeys: undefined }))).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
  });

  it('branches on data.status, never on the event name', () => {
    const sign = (data: Record<string, unknown>) => hmacHex('sha256', '11111', kashierSignaturePayload(data)!);
    const run = (event: string, status: string) => {
      const data = { ...KASHIER_DATA, status };
      return kashier.verifyWebhook(input(data, event, sign(data)));
    };
    expect(run('pay', 'FAILURE')).toMatchObject({ ok: true, transaction: { status: 'FAILED' } });
    expect(run('pay', 'PENDING')).toMatchObject({ ok: true, transaction: { status: 'PENDING' } });
    expect(run('authorize', 'SUCCESS')).toMatchObject({ ok: true, transaction: { status: 'PENDING' } });
    expect(run('capture', 'SUCCESS')).toMatchObject({ ok: true, transaction: { status: 'PAID' } });
    expect(run('refund', 'SUCCESS')).toMatchObject({ ok: true, transaction: { status: 'REFUNDED' } });
    expect(run('void', 'SUCCESS')).toMatchObject({ ok: true, transaction: { status: 'VOIDED' } });
    expect(run('pay', 'SOMETHING')).toEqual({ ok: false, reason: 'BAD_PAYLOAD' });
  });

  it('reports a fee only when amount, settledAmount, fees and VAT agree; otherwise it stays unknown', () => {
    expect(kashierFee(100, { totalSellingFees: 2.5, vat: 0.35, settledAmount: 97.15 })).toEqual({ feeAmount: 2.85, feeVatAmount: 0.35, settledAmount: 97.15 });
    expect(kashierFee(100, { totalSellingFees: 2.85, settledAmount: 97.15 })).toEqual({ feeAmount: 2.85, feeVatAmount: null, settledAmount: 97.15 });
    // The VAT is inside the fee.
    expect(kashierFee(100, { totalSellingFees: 2.85, vat: 0.35, settledAmount: 97.15 })).toEqual({ feeAmount: 2.85, feeVatAmount: 0.35, settledAmount: 97.15 });
    expect(kashierFee(100, { totalSellingFees: 2.5, vat: 0.35, settledAmount: 90 })).toBeNull();
    expect(kashierFee(100, { totalSellingFees: 2.5 })).toBeNull();
    expect(kashierFee(null, { totalSellingFees: 2.5, settledAmount: 97.5 })).toBeNull();
    expect(kashierFee(100, null)).toBeNull();
    const withFee = { ...KASHIER_DATA, settlementInfo: { totalSellingFees: 0.14, settledAmount: 0.86 } };
    const sign = (data: Record<string, unknown>) => hmacHex('sha256', '11111', kashierSignaturePayload(data)!);
    expect(kashier.verifyWebhook(input(withFee, 'pay', sign(withFee)))).toMatchObject({ ok: true, transaction: { fee: { feeAmount: 0.14, feeVatAmount: null, settledAmount: 0.86 } } });
    expect(kashier.verifyWebhook(input(KASHIER_DATA))).toMatchObject({ ok: true, transaction: { fee: null } });
  });
});

const PAYMOB_OBJ = {
  amount_cents: 15050,
  created_at: '2026-12-01T10:00:00.000000',
  currency: 'EGP',
  error_occured: false,
  has_parent_transaction: false,
  id: 987654,
  integration_id: 1234,
  is_3d_secure: true,
  is_auth: false,
  is_capture: false,
  is_refunded: false,
  is_standalone_payment: true,
  is_voided: false,
  order: { id: 555, merchant_order_id: '1001' },
  owner: 77,
  pending: false,
  source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
  success: true,
};
const paymobInput = (obj: Record<string, unknown>, secret = 'paymob-secret', hmac?: string) => ({
  body: { type: 'TRANSACTION', obj },
  query: { hmac: hmac ?? hmacHex('sha512', secret, paymobSignaturePayload(PAYMOB_OBJ)) },
  headers: {},
  secret,
});

describe('paymob webhook', () => {
  it('concatenates the documented fields in order, booleans as text', () => {
    expect(paymobSignaturePayload(PAYMOB_OBJ)).toBe(
      [
        '15050', '2026-12-01T10:00:00.000000', 'EGP', 'false', 'false', '987654', '1234', 'true', 'false',
        'false', 'false', 'true', 'false', '555', '77', 'false', '2346', 'MasterCard', 'card', 'true',
      ].join(''),
    );
  });

  it('accepts a signed callback and reads cents as major units', () => {
    expect(paymob.verifyWebhook(paymobInput(PAYMOB_OBJ))).toMatchObject({
      ok: true,
      transaction: {
        providerTransactionId: '987654',
        merchantOrderRef: '1001',
        status: 'PAID',
        amount: 150.5,
        currencyCode: 'EGP',
        fee: null,
      },
    });
  });

  it('rejects a wrong secret and a tampered amount', () => {
    expect(paymob.verifyWebhook(paymobInput(PAYMOB_OBJ, 'wrong', hmacHex('sha512', 'paymob-secret', paymobSignaturePayload(PAYMOB_OBJ))))).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(paymob.verifyWebhook(paymobInput({ ...PAYMOB_OBJ, amount_cents: 1 }))).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
  });

  it('maps pending, refunded, voided and failed', () => {
    const run = (patch: Record<string, unknown>) => {
      const obj = { ...PAYMOB_OBJ, ...patch };
      return paymob.verifyWebhook({ ...paymobInput(obj), query: { hmac: hmacHex('sha512', 'paymob-secret', paymobSignaturePayload(obj)) } });
    };
    expect(run({ pending: true })).toMatchObject({ transaction: { status: 'PENDING' } });
    expect(run({ is_refunded: true })).toMatchObject({ transaction: { status: 'REFUNDED' } });
    expect(run({ is_voided: true })).toMatchObject({ transaction: { status: 'VOIDED' } });
    expect(run({ success: false })).toMatchObject({ transaction: { status: 'FAILED' } });
  });
});
