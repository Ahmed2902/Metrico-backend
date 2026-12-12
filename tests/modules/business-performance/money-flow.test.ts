import { describe, expect, it } from 'vitest';

import {
  buildMoneyFlow,
  courierCash,
  gatewayCash,
  type CourierCashRow,
} from '../../../src/modules/business-performance/money-flow.js';
import type { Line } from '../../../src/modules/business-performance/money-statement.js';

const line = (amount: number): Line => ({
  amount,
  knownAmount: amount,
  state: 'KNOWN',
  coverage: null,
  sources: [],
  notes: [],
});
const delivered = (
  cod: number | null,
  ship: number | null = 50,
  codFee: number | null = 10,
  currencyCode: string | null = 'EGP',
): CourierCashRow => ({
  status: 'DELIVERED',
  codAmount: cod,
  shippingFee: ship,
  codFee,
  currencyCode,
});
const stage = (flow: ReturnType<typeof buildMoneyFlow>, id: string) =>
  flow.stages.find((s) => s.id === id)!;

describe('money flow', () => {
  it('shows Shopify sales, after costs, Bosta cash and gateway cash as real stages, and adds what was received', () => {
    const flow = buildMoneyFlow({
      currency: 'EGP',
      netRevenue: line(900_000),
      netProfit: line(500_000),
      courier: {
        connected: true,
        rows: [
          delivered(1000),
          delivered(500),
          {
            status: 'RETURNED',
            codAmount: 700,
            shippingFee: 40,
            codFee: null,
            currencyCode: 'EGP',
          },
        ],
      },
      gateways: { connected: true, rows: [{ amount: 300, fee: 9, currencyCode: 'EGP' }] },
    });
    expect(flow.stages.map((s) => [s.id, s.amount, s.state])).toEqual([
      ['SHOPIFY_SALES', 900_000, 'KNOWN'],
      ['AFTER_COSTS', 500_000, 'KNOWN'],
      // 1,500 collected on delivered parcels; 120 + 40 in fees; the returned parcel collected nothing.
      ['COURIER_CASH', 1340, 'KNOWN'],
      ['GATEWAY_CASH', 291, 'KNOWN'],
    ]);
    expect(flow.received).toEqual({ amount: 1631, knownAmount: 1631, state: 'KNOWN' });
    expect(flow.courier).toMatchObject({
      codCollected: 1500,
      fees: 160,
      delivered: 2,
      returned: 1,
    });
  });

  it('never shows a source that is not connected as zero', () => {
    const flow = buildMoneyFlow({
      currency: 'EGP',
      netRevenue: line(100),
      netProfit: line(40),
      courier: { connected: false, rows: [] },
      gateways: { connected: false, rows: [] },
    });
    expect(stage(flow, 'COURIER_CASH')).toMatchObject({ amount: null, state: 'NOT_CONNECTED' });
    expect(stage(flow, 'GATEWAY_CASH')).toMatchObject({ amount: null, state: 'NOT_CONNECTED' });
    expect(flow.received).toEqual({ amount: null, knownAmount: 0, state: 'NOT_CONNECTED' });
    expect(flow.courier).toBeNull();
  });

  it('is partial, not zero, when Bosta or a gateway leaves out an amount or a fee', () => {
    const flow = buildMoneyFlow({
      currency: 'EGP',
      netRevenue: line(100),
      netProfit: line(40),
      courier: { connected: true, rows: [delivered(1000), delivered(null)] },
      gateways: { connected: true, rows: [{ amount: 300, fee: null, currencyCode: 'EGP' }] },
    });
    expect(stage(flow, 'COURIER_CASH')).toMatchObject({
      amount: null,
      knownAmount: 880,
      state: 'PARTIAL',
    });
    expect(stage(flow, 'GATEWAY_CASH')).toMatchObject({
      amount: null,
      knownAmount: 300,
      state: 'PARTIAL',
    });
    expect(flow.received).toEqual({ amount: null, knownAmount: 1180, state: 'PARTIAL' });
  });

  it('leaves out and counts money in another currency', () => {
    expect(courierCash([delivered(1000, 50, 10, 'USD'), delivered(200)], 'EGP')).toMatchObject({
      codCollected: 200,
      otherCurrency: 1,
      delivered: 1,
    });
    expect(
      gatewayCash(
        [
          { amount: 10, fee: 1, currencyCode: 'USD' },
          { amount: 50, fee: 2, currencyCode: null },
        ],
        'EGP',
      ),
    ).toMatchObject({ paid: 50, net: 48, otherCurrency: 1, transactions: 1 });
  });

  it('takes refunds off the card payments and says the stage is unverified', () => {
    expect(
      gatewayCash(
        [
          { amount: 500, fee: 10, currencyCode: 'EGP' },
          { status: 'REFUNDED', amount: 120, fee: null, currencyCode: 'EGP' },
        ],
        'EGP',
      ),
    ).toMatchObject({ paid: 500, refunded: 120, fees: 10, net: 370, transactions: 1, withoutFee: 0 });
    const flow = buildMoneyFlow({
      currency: 'EGP',
      netRevenue: line(1000),
      netProfit: line(300),
      courier: { connected: false, rows: [] },
      gateways: { connected: true, rows: [{ amount: 500, fee: 10, currencyCode: 'EGP' }] },
    });
    const stage = flow.stages.find((s) => s.id === 'GATEWAY_CASH')!;
    expect(stage.amount).toBe(490);
    expect(stage.notes.join(' ')).toContain('not yet confirmed on a live account');
  });
});
