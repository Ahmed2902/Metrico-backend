import { describe, expect, it } from 'vitest';

import { explainMetric, EXPLAIN_METRICS } from '../../../src/modules/business-performance/metric-explain.js';
import { buildMoneyStatement, knownValue, measure, unknownValue, type DayMoney, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';

const order = (date: string, over: Partial<OrderMoney> = {}): OrderMoney => ({
  date, grossSales: knownValue(1000), discounts: knownValue(100), refunds: knownValue(50), shippingCharged: knownValue(50), shippingCost: knownValue(40), shippingSource: 'SHOPIFY_SHIPPING_CHARGE',
  cogsUnit: knownValue(300), cogsCustom: measure(), paymentFeesActual: measure(), paymentFeesEstimated: knownValue(20), otherCosts: {}, otherCostsUnknown: 0, otherCostsTotal: 0, ...over,
});
const day = (date: string, over: Partial<DayMoney> = {}): DayMoney => ({ date, adSpend: [], fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0, ...over });
const range = { from: '2026-03-01', to: '2026-03-03' };
const statement = (orders: OrderMoney[], days: DayMoney[]) => buildMoneyStatement({ from: range.from, to: range.to, groupBy: 'month', orders, days, noAdChannels: false, connectedChannels: ['META'] }).total;
const courier = { connected: true, codCollected: 900, fees: 100, net: 800, delivered: 8, returned: 2 };

describe('how it adds up (AHM-289)', () => {
  const days = [day('2026-03-01', { adSpend: [{ provider: 'META', amount: 200, unavailable: 0 }], fixed: 30, oneOff: 10 })];
  const s = statement([order('2026-03-01'), order('2026-03-02')], days);

  it('adds up to the headline number for every covered additive metric', () => {
    for (const metric of ['sales', 'netProfit', 'contributionAfterAds', 'adSpend', 'codCollected'] as const) {
      const out = explainMetric(metric, s, courier, range, 'EGP');
      expect(out.addsUp.matches, metric).toBe(true);
      expect(out.state, metric).toBe('KNOWN');
    }
    expect(explainMetric('sales', s, null, range, 'EGP').value).toBe(1700);
  });

  it('computes the ratios from the same lines', () => {
    expect(explainMetric('roas', s, null, range, 'EGP').value).toBe(8.5);
    const before = s.contributionBeforeAds.amount!;
    expect(explainMetric('breakEvenRoas', s, null, range, 'EGP').value).toBe(Math.round((1700 / before) * 100) / 100);
    expect(explainMetric('deliveryRate', s, courier, range, 'EGP').value).toBe(80);
  });

  it('names an Unknown input and never shows it as 0', () => {
    const unknown = statement([order('2026-03-01', { cogsUnit: unknownValue() })], days);
    const out = explainMetric('netProfit', unknown, courier, range, 'EGP');
    expect(out.value).toBeNull();
    expect(out.state).not.toBe('KNOWN');
    expect(out.missing.length).toBeGreaterThan(0);
    expect(out.addsUp.computed).toBeNull();
    expect(out.addsUp.matches).toBeNull();
  });

  it('asks to connect a courier for delivery inputs', () => {
    for (const metric of ['deliveryRate', 'codCollected'] as const) {
      const out = explainMetric(metric, s, { ...courier, connected: false }, range, 'EGP');
      expect(out).toMatchObject({ value: null, state: 'UNKNOWN', unavailable: 'Connect a courier to see this.', inputs: [] });
    }
  });

  it('has an explain for every metric key', () => {
    for (const metric of EXPLAIN_METRICS) expect(() => explainMetric(metric, s, courier, range, 'EGP')).not.toThrow();
  });
});
