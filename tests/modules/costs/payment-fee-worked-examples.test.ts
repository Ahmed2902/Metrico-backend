import { describe, expect, it } from 'vitest';

import type { CourierFeeShipment } from '../../../src/modules/costs/courier-fee-resolver.js';
import type { PaymentFeeRepository } from '../../../src/modules/costs/payment-fee.repository.js';
import { gatewayKeyOf, type FeeRuleRow, type GatewayFeeRow } from '../../../src/modules/costs/payment-fee-resolver.js';
import { PaymentFeeService } from '../../../src/modules/costs/payment-fee.service.js';

/**
 * Order fees worked out by hand. The comment above each expectation is the calculation on paper; the code has to agree
 * with it. If one fails, find out which of the two is wrong: do not copy the output here.
 *
 * The examples go through the service, so the charged amount is built from the stored order and refunds as in production.
 */
interface Example {
  gateways: string[];
  currentTotal: number;
  refunded?: number[];
  currency?: string;
  rules?: Array<{ gateway: string; percent: number; fixed: number; currency?: string }>;
  /** Fees on paid Kashier transactions matched to the order. */
  kashierFees?: number[];
  /** COD fees on the order's delivery shipments. */
  courierCodFees?: number[];
}

const at = new Date('2026-03-10T12:00:00.000Z');

function serviceFor(examples: Example[]) {
  const rows = examples.map((e, i) => ({
    id: `o${i}`,
    shopifyCreatedAt: at,
    currencyCode: e.currency ?? 'EGP',
    currentTotalAmount: e.currentTotal,
    paymentGateways: e.gateways.map((name) => ({ gatewayKey: gatewayKeyOf(name), gatewayName: name, amount: null })),
    paymentFeesActual: [],
    refunds: (e.refunded ?? []).map((totalRefunded) => ({ totalRefunded })),
  }));
  const rules: FeeRuleRow[] = examples.flatMap((e) => e.rules ?? []).map((r) => ({
    gatewayKey: gatewayKeyOf(r.gateway),
    displayName: r.gateway,
    percent: r.percent,
    fixedAmount: r.fixed,
    currencyCode: r.currency ?? 'EGP',
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveUntil: null,
    version: 1,
  }));
  const indexOf = (id: string) => examples[Number(id.slice(1))]!;
  const repository = {
    storeInfo: () => Promise.resolve({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', shopifyConnection: { scopes: [] } }),
    rules: () => Promise.resolve(rules),
    order: (_storeId: string, id: string) => Promise.resolve(rows.find((r) => r.id === id) ?? null),
    orders: () => Promise.resolve(rows),
    gatewayFeesByOrder: (_storeId: string, ids: string[]) =>
      Promise.resolve(new Map<string, GatewayFeeRow[]>(ids.map((id) => [id, (indexOf(id).kashierFees ?? []).map((fee) => ({ provider: 'KASHIER', fee, currencyCode: 'EGP' }))]))),
  } as unknown as PaymentFeeRepository;
  const courier = {
    shipmentsByOrder: (_storeId: string, ids: string[]) =>
      Promise.resolve(
        new Map<string, CourierFeeShipment[]>(
          ids.map((id) => [
            id,
            (indexOf(id).courierCodFees ?? []).map((codFee, i) => ({ shipmentId: `s${i}`, provider: 'BOSTA', kind: i === 0 ? 'FORWARD' : 'EXCHANGE', status: 'DELIVERED', shippingFee: 45, codFee, currencyCode: 'EGP', superseded: false })),
          ]),
        ),
      ),
  };
  return new PaymentFeeService(repository, () => new Date('2026-03-12T12:00:00.000Z'), courier);
}
const feesOf = (example: Example) => serviceFor([example]).orderFees('store', 'o0');

const paymobRule = { gateway: 'Paymob', percent: 2.75, fixed: 3 };

describe('order fees worked out by hand', () => {
  it('one gateway, percent plus fixed', async () => {
    // Order 1,200. 1% is 12, so 2% is 24 and 0.75% is 9: together 33. Plus the fixed 3 = 36.
    expect(await feesOf({ gateways: ['Paymob'], currentTotal: 1200, rules: [paymobRule] })).toMatchObject({ total: 36, status: 'KNOWN', lines: [{ source: 'ESTIMATED' }] });
  });

  it('one gateway, an amount that does not divide evenly', async () => {
    // Order 333.33 at 2.9% + 1.25. 3% is 9.9999, less 0.1% (0.33333) = 9.66657. Plus 1.25 = 10.91657.
    expect(await feesOf({ gateways: ['Paymob'], currentTotal: 333.33, rules: [{ gateway: 'Paymob', percent: 2.9, fixed: 1.25 }] })).toMatchObject({ total: 10.91657 });
  });

  it('two gateways without amounts', async () => {
    // Order 1,000 by Paymob (2.75% + 3) and Fawry (1%). All on Paymob is 30.50, all on Fawry is 10, half and half is 21.75.
    // Shopify does not say the split, so there is no right number: Unknown, not one of these and not 0.
    const r = await feesOf({ gateways: ['Paymob', 'Fawry'], currentTotal: 1000, rules: [paymobRule, { gateway: 'Fawry', percent: 1, fixed: 0 }] });
    expect(r).toMatchObject({ total: null, knownSubtotal: 0, status: 'INCOMPLETE' });
    expect(r.lines.map((l) => [l.amount, l.reason])).toEqual([[null, 'NO_AMOUNT'], [null, 'NO_AMOUNT']]);
  });

  it('two gateways without amounts, where one costs nothing', async () => {
    // The gift card is 0% + 0: 0 whatever it paid. Paymob's share is still not known, so the order stays Unknown.
    const free = { gateway: 'gift_card', percent: 0, fixed: 0 };
    const r = await feesOf({ gateways: ['gift_card', 'Paymob'], currentTotal: 1000, rules: [free, paymobRule] });
    expect(r.lines.map((l) => l.amount)).toEqual([0, null]);
    expect(r.total).toBeNull();
    // With a Kashier payment of which Kashier reported the fee (19.40) both parts are known: 0 + 19.40 = 19.40.
    expect(await feesOf({ gateways: ['gift_card', 'Kashier'], currentTotal: 1000, rules: [free], kashierFees: [19.4] })).toMatchObject({ total: 19.4, status: 'KNOWN' });
  });

  it('the fee Kashier reported, with two Kashier names on the order', async () => {
    // One payment, for which Kashier took 27.50. Two names (a failed card, then a wallet) do not make it 55.
    expect(await feesOf({ gateways: ['Kashier Card', 'Kashier Wallet'], currentTotal: 1000, kashierFees: [27.5] })).toMatchObject({ total: 27.5, status: 'KNOWN' });
    // Two real payments: 12.25 + 8.10 = 20.35.
    expect(await feesOf({ gateways: ['Kashier Card', 'Kashier Wallet'], currentTotal: 1000, kashierFees: [12.25, 8.1] })).toMatchObject({ total: 20.35, status: 'KNOWN' });
  });

  it('cash on delivery with a courier fee', async () => {
    const rules = [{ gateway: 'Cash on Delivery (COD)', percent: 1, fixed: 5 }];
    // Order 850. The rule would give 8.50 + 5 = 13.50, but the courier really charged 8: the fee is 8.
    expect(await feesOf({ gateways: ['Cash on Delivery (COD)'], currentTotal: 850, rules, courierCodFees: [8] })).toMatchObject({ total: 8, lines: [{ source: 'COURIER' }] });
    // A delivery (8) and an exchange (2.50), both charged: 10.50.
    expect(await feesOf({ gateways: ['Cash on Delivery (COD)'], currentTotal: 850, rules, courierCodFees: [8, 2.5] })).toMatchObject({ total: 10.5 });
    // The same single fee under an English and an Arabic name is still 8.
    expect(await feesOf({ gateways: ['Cash on Delivery (COD)', 'الدفع عند التوصيل'], currentTotal: 850, rules, courierCodFees: [8] })).toMatchObject({ total: 8 });
  });

  it('cash on delivery without a courier', async () => {
    // Order 850 with a rule of 1% + 5: 8.50 + 5 = 13.50.
    expect(await feesOf({ gateways: ['Cash on Delivery (COD)'], currentTotal: 850, rules: [{ gateway: 'Cash on Delivery (COD)', percent: 1, fixed: 5 }] })).toMatchObject({ total: 13.5, lines: [{ source: 'ESTIMATED' }] });
    // No courier and no rule: nobody said what it cost.
    expect(await feesOf({ gateways: ['Cash on Delivery (COD)'], currentTotal: 850 })).toMatchObject({ total: null, lines: [{ source: 'UNKNOWN', reason: 'NO_RULE' }] });
  });

  it('an order in another currency than the rule', async () => {
    // Order 100 USD, rule 2.75% + 3 EGP. 2.75 USD + 3 EGP is not one number without an exchange rate: Unknown.
    expect(await feesOf({ gateways: ['Paymob'], currentTotal: 100, currency: 'USD', rules: [paymobRule] })).toMatchObject({ total: null, lines: [{ amount: null, reason: 'CURRENCY_MISMATCH' }] });
  });

  it('a partial refund', async () => {
    // Charged 1,000, then 250 of goods returned: 750 is left. The gateway charged on the 1,000 it processed:
    // 2.75% of 1,000 = 27.50, plus 3 = 30.50. (On the remaining 750 it would be 23.625, which is wrong.)
    expect(await feesOf({ gateways: ['Paymob'], currentTotal: 750, refunded: [250], rules: [paymobRule] })).toMatchObject({ total: 30.5 });
    // The same order refunded in two steps, 100 and 150.
    expect(await feesOf({ gateways: ['Paymob'], currentTotal: 750, refunded: [100, 150], rules: [paymobRule] })).toMatchObject({ total: 30.5 });
  });

  it('no rule', async () => {
    expect(await feesOf({ gateways: ['Fawry'], currentTotal: 1000, rules: [paymobRule] })).toMatchObject({ total: null, lines: [{ source: 'UNKNOWN', reason: 'NO_RULE' }] });
  });

  it('a period adds the orders up, and withholds the total while one is Unknown', async () => {
    const card: Example = { gateways: ['Paymob'], currentTotal: 1200, rules: [paymobRule] }; // 36
    const kashier: Example = { gateways: ['Kashier Card', 'Kashier Wallet'], currentTotal: 1000, kashierFees: [27.5] }; // 27.50
    const cod: Example = { gateways: ['COD', 'Cash on Delivery'], currentTotal: 850, courierCodFees: [8] }; // 8
    const range = { from: '2026-03-01', to: '2026-03-12', days: 30 };
    // 36 + 27.50 + 8 = 71.50
    expect(await serviceFor([card, kashier, cod]).summary('store', range)).toMatchObject({ orders: 3, knownOrders: 3, estimated: 36, gateway: 27.5, courier: 8, total: 71.5 });
    // A fourth order with no rule: 71.50 is what is known, the total is not.
    expect(await serviceFor([card, kashier, cod, { gateways: ['Fawry'], currentTotal: 500 }]).summary('store', range)).toMatchObject({ orders: 4, unknownOrders: 1, knownSubtotal: 71.5, total: null });
  });
});
