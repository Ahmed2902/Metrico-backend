import { describe, expect, it } from 'vitest';

import {
  gatewayKeyOf,
  resolveOrderPaymentFees,
  summarisePaymentFees,
  type FeeRuleRow,
  type PaymentFeeOrderInput,
} from '../../../src/modules/costs/payment-fee-resolver.js';

const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const order = (over: Partial<PaymentFeeOrderInput> = {}): PaymentFeeOrderInput => ({
  orderId: 'o1',
  createdAt: d('2026-03-10'),
  currencyCode: 'EGP',
  chargedTotal: 1000,
  gateways: [{ gatewayKey: 'paymob', gatewayName: 'Paymob', amount: null }],
  actualFees: [],
  ...over,
});
const rule = (over: Partial<FeeRuleRow> = {}): FeeRuleRow => ({
  gatewayKey: 'paymob',
  displayName: 'Paymob',
  percent: 2.5,
  fixedAmount: 3,
  currencyCode: 'EGP',
  effectiveFrom: d('2026-01-01'),
  effectiveUntil: null,
  version: 1,
  ...over,
});
const sp = { gatewayKey: 'shopify_payments', gatewayName: 'Shopify Payments', amount: null };

describe('payment fee resolver (AHM-181)', () => {
  it('normalises gateway names to a key', () => {
    expect(gatewayKeyOf('Cash on Delivery (COD)')).toBe('cash_on_delivery_cod');
    expect(gatewayKeyOf('  Shopify Payments ')).toBe('shopify_payments');
    expect(gatewayKeyOf('shopify_payments')).toBe('shopify_payments');
    // A manual payment method can be named in Arabic; it must not disappear.
    expect(gatewayKeyOf('الدفع عند الاستلام')).toBe('الدفع_عند_الاستلام');
    expect(gatewayKeyOf(' (--) ')).toBe('');
  });

  it('gives one key to the same name written with other Unicode forms or with Arabic diacritics', () => {
    expect(gatewayKeyOf('الدَّفع عند الاستلام')).toBe('الدفع_عند_الاستلام');
    // Alef followed by a combining hamza is the same letter as the single character.
    expect(gatewayKeyOf('عند ال\u0627\u0655ستلام')).toBe(gatewayKeyOf('عند ال\u0625ستلام'));
    // Arabic presentation forms (copied from some PDFs) and full-width Latin.
    expect(gatewayKeyOf('\uFED3\uFBFF\uFEB0\uFE8D')).toBe(gatewayKeyOf('\u0641\u06CC\u0632\u0627'));
    expect(gatewayKeyOf('Ｐａｙｍｏｂ')).toBe('paymob');
    expect(gatewayKeyOf('Cre\u0301dit')).toBe(gatewayKeyOf('Cr\u00e9dit'));
    // A symbol stays a separator: it must not become letters.
    expect(gatewayKeyOf('Paymob™')).toBe('paymob');
  });

  it('leaves the key of every ASCII name as it was before other scripts were supported', () => {
    const before = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const ascii = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code));
    for (const c of ascii) expect(gatewayKeyOf(`A${c}b`), JSON.stringify(c)).toBe(before(`A${c}b`));
    for (const name of ['Cash on Delivery (COD)', 'shopify_payments', 'PayPal Express Checkout', 'Paymob - Card/Wallet', 'gift_card']) expect(gatewayKeyOf(name)).toBe(before(name));
  });

  describe('Shopify Payments actual fees', () => {
    const fee = (sourceId: string, feeAmount: number) => ({ sourceId, feeAmount, currencyCode: 'EGP', occurredAt: d('2026-03-11') });
    it('is the sum of the balance-transaction fees exactly, labelled Actual', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [sp], actualFees: [fee('t1', 32.5)] }), []);
      expect(r.lines[0]).toMatchObject({ source: 'ACTUAL', amount: 32.5, basis: { actualRecords: 1 } });
      expect(r).toMatchObject({ total: 32.5, status: 'KNOWN' });
    });
    it('keeps a fee refund as Shopify reports it (a negative row), without guessing', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [sp], actualFees: [fee('t1', 32.5), fee('t2', -10)] }), []);
      expect(r.lines[0]).toMatchObject({ source: 'ACTUAL', amount: 22.5 });
    });
    it('does not need the gateway recorded when actual fees exist', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [], actualFees: [fee('t1', 5)] }), []);
      expect(r.lines[0]).toMatchObject({ gatewayKey: 'shopify_payments', source: 'ACTUAL', amount: 5 });
    });
    it('ignores a rule when actual fees exist', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [sp], actualFees: [fee('t1', 5)] }), [rule({ gatewayKey: 'shopify_payments' })]);
      expect(r.lines[0]!.source).toBe('ACTUAL');
    });
    it('is Unknown when actual fees are in another currency (no conversion)', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [sp], actualFees: [{ ...fee('t1', 5), currencyCode: 'USD' }] }), []);
      expect(r.lines[0]).toMatchObject({ source: 'UNKNOWN', reason: 'CURRENCY_MISMATCH', amount: null });
    });
    it('falls back to an estimated rule when no actual fee has synced, and flags it', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [sp] }), [rule({ gatewayKey: 'shopify_payments' })]);
      expect(r.lines[0]).toMatchObject({ source: 'ESTIMATED', amount: 28, fallbackFromActual: true });
    });
    it('is Unknown, not zero, when there is neither an actual fee nor a rule', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [sp] }), []);
      expect(r.lines[0]).toMatchObject({ source: 'UNKNOWN', reason: 'NO_RULE', fallbackFromActual: true });
      expect(r.total).toBeNull();
    });
  });

  describe('estimated rules for other gateways', () => {
    it('percent of the charged amount plus the fixed fee, labelled Estimated', () => {
      const r = resolveOrderPaymentFees(order(), [rule()]);
      expect(r.lines[0]).toMatchObject({ source: 'ESTIMATED', amount: 28, basis: { ruleVersion: 1, percent: 2.5, fixedAmount: 3, base: 1000 } });
      expect(r).toMatchObject({ total: 28, status: 'KNOWN' });
    });
    it('a zero rule is a real zero (for example cash on delivery set to 0%)', () => {
      const r = resolveOrderPaymentFees(
        order({ gateways: [{ gatewayKey: 'cod', gatewayName: 'COD', amount: null }] }),
        [rule({ gatewayKey: 'cod', percent: 0, fixedAmount: 0 })],
      );
      expect(r.lines[0]).toMatchObject({ source: 'ESTIMATED', amount: 0 });
    });
    it('a gateway with no rule is Unknown, never zero', () => {
      const r = resolveOrderPaymentFees(order(), []);
      expect(r.lines[0]).toMatchObject({ source: 'UNKNOWN', reason: 'NO_RULE', amount: null });
      expect(r).toMatchObject({ total: null, status: 'INCOMPLETE' });
    });
    it('uses the rule that applied on the order date', () => {
      const rules = [
        rule({ percent: 2, fixedAmount: 0, effectiveUntil: d('2026-03-01'), version: 1 }),
        rule({ percent: 3, fixedAmount: 0, effectiveFrom: d('2026-03-01'), version: 2 }),
      ];
      expect(resolveOrderPaymentFees(order({ createdAt: d('2026-02-20') }), rules).lines[0]!.amount).toBe(20);
      expect(resolveOrderPaymentFees(order({ createdAt: d('2026-03-20') }), rules).lines[0]!.amount).toBe(30);
    });
    it('does not convert currency: a rule in another currency is Unknown', () => {
      const r = resolveOrderPaymentFees(order({ currencyCode: 'USD' }), [rule()]);
      expect(r.lines[0]).toMatchObject({ source: 'UNKNOWN', reason: 'CURRENCY_MISMATCH' });
    });
    it('is Unknown without a charged amount', () => {
      const r = resolveOrderPaymentFees(order({ chargedTotal: null }), [rule()]);
      expect(r.lines[0]).toMatchObject({ source: 'UNKNOWN', reason: 'NO_AMOUNT' });
    });
    it('with several gateways it never splits the amount itself', () => {
      const gateways = [
        { gatewayKey: 'paymob', gatewayName: 'Paymob', amount: null },
        { gatewayKey: 'fawry', gatewayName: 'Fawry', amount: null },
      ];
      const r = resolveOrderPaymentFees(order({ gateways }), [rule(), rule({ gatewayKey: 'fawry' })]);
      expect(r.lines.every((l) => l.reason === 'NO_AMOUNT')).toBe(true);
      const withAmounts = resolveOrderPaymentFees(
        order({ gateways: gateways.map((g, i) => ({ ...g, amount: i === 0 ? 600 : 400 })) }),
        [rule({ percent: 2, fixedAmount: 0 }), rule({ gatewayKey: 'fawry', percent: 1, fixedAmount: 0 })],
      );
      expect(withAmounts.lines.map((l) => l.amount)).toEqual([12, 4]);
    });
    it('a rule of 0% and 0 is a known zero with several gateways, or with no amount at all', () => {
      const zero = rule({ gatewayKey: 'manual', percent: 0, fixedAmount: 0 });
      const manual = { gatewayKey: 'manual', gatewayName: 'manual', amount: null };
      const r = resolveOrderPaymentFees(order({ gateways: [sp, manual], actualFees: [{ sourceId: 't1', feeAmount: 32.5, currencyCode: 'EGP', occurredAt: d('2026-03-11') }] }), [zero]);
      expect(r.lines[1]).toMatchObject({ source: 'ESTIMATED', amount: 0, reason: null });
      expect(r.lines[1]!.basis).not.toHaveProperty('base');
      expect(r).toMatchObject({ total: 32.5, status: 'KNOWN' });
      expect(resolveOrderPaymentFees(order({ gateways: [manual], chargedTotal: null }), [zero])).toMatchObject({ total: 0, status: 'KNOWN' });
    });
    it('a fixed fee or a percent stays Unknown with several gateways: one of them may be a failed attempt', () => {
      const gateways = [sp, { gatewayKey: 'manual', gatewayName: 'manual', amount: null }];
      for (const over of [{ percent: 0, fixedAmount: 5 }, { percent: 1, fixedAmount: 0 }]) {
        const r = resolveOrderPaymentFees(order({ gateways }), [rule({ gatewayKey: 'shopify_payments', percent: 0, fixedAmount: 0 }), rule({ gatewayKey: 'manual', ...over })]);
        expect(r.lines[1]).toMatchObject({ source: 'UNKNOWN', reason: 'NO_AMOUNT', amount: null });
        expect(r.total).toBeNull();
      }
    });
    it('an order with no gateway data is Unknown', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [] }), [rule()]);
      expect(r.lines[0]).toMatchObject({ reason: 'NO_GATEWAY_DATA' });
      expect(r.total).toBeNull();
    });
  });

  describe('summary', () => {
    it('splits Actual and Estimated, counts Unknown by gateway, and withholds the total while any is unknown', () => {
      const rules = [rule()];
      const rows = [
        resolveOrderPaymentFees(order({ orderId: 'a' }), rules),
        resolveOrderPaymentFees(order({ orderId: 'b', gateways: [sp], actualFees: [{ sourceId: 'x', feeAmount: 40, currencyCode: 'EGP', occurredAt: d('2026-03-11') }] }), rules),
        resolveOrderPaymentFees(order({ orderId: 'c', gateways: [{ gatewayKey: 'fawry', gatewayName: 'Fawry', amount: null }] }), rules),
      ];
      const s = summarisePaymentFees(rows);
      expect(s).toMatchObject({ orders: 3, knownOrders: 2, unknownOrders: 1, actual: 40, estimated: 28, knownSubtotal: 68, total: null });
      expect(s.unknownByGateway).toEqual([{ gatewayKey: 'fawry', gatewayName: 'Fawry', orders: 1, reason: 'NO_RULE' }]);
    });
    it('counts fallback orders for the Data quality prompt', () => {
      const s = summarisePaymentFees([resolveOrderPaymentFees(order({ gateways: [sp] }), [rule({ gatewayKey: 'shopify_payments' })])]);
      expect(s).toMatchObject({ fallbackOrders: 1, total: 28 });
    });
  });

  describe('fees Paymob and Kashier reported (gateway fees in profit)', () => {
    const kashier = { gatewayKey: 'kashier', gatewayName: 'Kashier', amount: null };
    const paid = (fee: number | null, provider: 'PAYMOB' | 'KASHIER' = 'KASHIER', currencyCode: string | null = 'EGP') => ({ provider, fee, currencyCode });

    it('uses the fee the gateway reported, as a real charge that beats the merchant rule', () => {
      const r = resolveOrderPaymentFees(order({ gateways: [kashier], gatewayFees: [paid(27.5)] }), [rule({ gatewayKey: 'kashier' })]);
      expect(r.lines[0]).toMatchObject({ source: 'GATEWAY', amount: 27.5, reason: null, basis: { gatewayTransactions: 1 } });
      expect(r).toMatchObject({ total: 27.5, status: 'KNOWN' });
    });
    it('matches a Shopify gateway name that only contains the provider', () => {
      const g = { gatewayKey: gatewayKeyOf('Paymob Accept'), gatewayName: 'Paymob Accept', amount: null };
      const r = resolveOrderPaymentFees(order({ gateways: [g], gatewayFees: [paid(10, 'PAYMOB'), paid(2.25, 'PAYMOB')] }), []);
      expect(r.lines[0]).toMatchObject({ source: 'GATEWAY', amount: 12.25, basis: { gatewayTransactions: 2 } });
    });
    it('falls back to the merchant rule when a paid transaction has no fee (Paymob sends none)', () => {
      const r = resolveOrderPaymentFees(order({ gatewayFees: [paid(null, 'PAYMOB')] }), [rule()]);
      expect(r.lines[0]).toMatchObject({ source: 'ESTIMATED', amount: 28 });
    });
    it('is Unknown, never zero, when the gateway sent no fee and there is no rule', () => {
      const r = resolveOrderPaymentFees(order({ gatewayFees: [paid(null, 'PAYMOB')] }), []);
      expect(r.lines[0]).toMatchObject({ source: 'UNKNOWN', amount: null, reason: 'NO_RULE' });
      expect(r.total).toBeNull();
    });
    it('does not use a fee in another currency, or another provider\'s fee', () => {
      expect(resolveOrderPaymentFees(order({ gateways: [kashier], gatewayFees: [paid(5, 'KASHIER', 'USD')] }), []).lines[0]!.source).toBe('UNKNOWN');
      expect(resolveOrderPaymentFees(order({ gateways: [kashier], gatewayFees: [paid(5, 'PAYMOB')] }), []).lines[0]!.source).toBe('UNKNOWN');
    });
    it('counts a reported fee once when two gateway names belong to the same provider, and names both', () => {
      const gateways = ['Kashier Card', 'Kashier Wallet'].map((gatewayName) => ({ gatewayKey: gatewayKeyOf(gatewayName), gatewayName, amount: null }));
      const r = resolveOrderPaymentFees(order({ gateways, gatewayFees: [paid(27.5)] }), []);
      expect(r.lines).toHaveLength(1);
      expect(r.lines[0]).toMatchObject({ gatewayKey: 'kashier_card', gatewayName: 'Kashier Card + Kashier Wallet', source: 'GATEWAY', amount: 27.5 });
      expect(r).toMatchObject({ total: 27.5, status: 'KNOWN' });
      expect(summarisePaymentFees([r])).toMatchObject({ gateway: 27.5, total: 27.5 });
    });
    it('keeps the fees of two providers on one order apart', () => {
      const gateways = [kashier, { gatewayKey: 'paymob', gatewayName: 'Paymob', amount: null }, { gatewayKey: 'kashier_wallet', gatewayName: 'Kashier Wallet', amount: null }];
      const r = resolveOrderPaymentFees(order({ gateways, gatewayFees: [paid(27.5), paid(10, 'PAYMOB')] }), []);
      expect(r.lines.map((l) => [l.gatewayName, l.amount])).toEqual([['Kashier + Kashier Wallet', 27.5], ['Paymob', 10]]);
      expect(r.total).toBe(37.5);
    });
    it('is counted in the summary as its own real charge', () => {
      const s = summarisePaymentFees([resolveOrderPaymentFees(order({ gateways: [kashier], gatewayFees: [paid(27.5)] }), [])]);
      expect(s).toMatchObject({ gateway: 27.5, estimated: 0, knownSubtotal: 27.5, total: 27.5 });
    });
  });
});
