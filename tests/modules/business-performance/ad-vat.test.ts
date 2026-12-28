import { describe, expect, it } from 'vitest';

import { withAdCost } from '../../../src/modules/business-performance/break-even.js';
import { explainMetric } from '../../../src/modules/business-performance/metric-explain.js';
import { totalCostsOf } from '../../../src/modules/business-performance/money-metrics.js';
import { adCostFactor, buildMoneyStatement, knownValue, measure, type DayMoney, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';
import { profitBreakdown } from '../../../src/modules/business-performance/overview.js';
import { profitWhy } from '../../../src/modules/business-performance/profit-why.js';
import { vatCompanyIn, vatPaidItems, vatPaidTotal } from '../../../src/modules/business-performance/vat.js';
import { adPlan, baselineFromStatement, evaluate } from '../../../src/modules/business-performance/what-if.js';
import { adVatCostRates, adVatRates } from '../../../src/modules/costs/index.js';

const order: OrderMoney = {
  date: '2026-03-01', grossSales: knownValue(1000), discounts: knownValue(0), refunds: knownValue(0), shippingCharged: knownValue(0), shippingCost: knownValue(0), shippingSource: 'SHOPIFY_SHIPPING_CHARGE',
  cogsUnit: knownValue(500), cogsCustom: measure(), paymentFeesActual: measure(), paymentFeesEstimated: knownValue(0), otherCosts: {}, otherCostsUnknown: 0, otherCostsTotal: 0,
};
const day = (adSpend: DayMoney['adSpend']): DayMoney => ({ date: '2026-03-01', adSpend, fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0 });
const store = (getsVatBack: boolean | null, percent = 14) => ({ getsVatBack, adBillVats: [{ provider: 'META', percent }] });
const march = { from: '2026-03-01', to: '2026-03-01' };
const spend: DayMoney['adSpend'] = [{ provider: 'META', amount: 100, unavailable: 0 }, { provider: 'TIKTOK', amount: 50, unavailable: 0 }];
const total = (of: ReturnType<typeof store>, ads = spend) =>
  buildMoneyStatement({ from: '2026-03-01', to: '2026-03-01', groupBy: 'day', orders: [order], days: [day(ads)], noAdChannels: false, connectedChannels: ['META', 'TIKTOK'], adVat: adVatCostRates(of) }).total;

describe('VAT on ad bills', () => {
  it('is a cost of its own only for a business that does not get it back', () => {
    expect(total(store(false))).toMatchObject({ adSpend: { amount: 150 }, adVat: { amount: 14, state: 'KNOWN' }, contributionAfterAds: { amount: 336 }, netProfit: { amount: 336 } });
    for (const other of [store(true), store(null), store(false, 0)]) {
      expect(total(other)).not.toHaveProperty('adVat');
      expect(total(other).netProfit.amount).toBe(350);
    }
    expect([...adVatRates(store(true))]).toEqual([['META', 14]]);
  });

  it('is Unknown with the part that is known when some spend is not', () => {
    expect(total(store(false), [{ provider: 'META', amount: 100, unavailable: 1 }])).toMatchObject({ adVat: { amount: null, knownAmount: 14, state: 'PARTIAL' }, netProfit: { amount: null } });
  });

  it('is in every list that has to add up to net profit', () => {
    const now = total(store(false));
    expect(totalCostsOf(now)).toBe(664);
    const breakdown = profitBreakdown(now, { connected: false } as never);
    expect(breakdown).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'adVat', amount: 14 })]));
    const explained = explainMetric('contributionAfterAds', now, null, march, 'EGP');
    expect(explained.addsUp.computed).toBe(336);
    expect(profitWhy(now, total(store(true)), 'EGP').join(' ')).toContain('VAT on ad bills');
  });

  it('raises the break-even: an ad has to earn the VAT too', () => {
    const now = total(store(false), [{ provider: 'META', amount: 100, unavailable: 0 }]);
    expect(adCostFactor(now)).toBeCloseTo(1.14);
    expect(adCostFactor(total(store(true)))).toBe(1);
    const result = { roas: 2, cpa: 500, marginRatio: 0.5 } as never;
    expect(withAdCost(result, 1.14)).toMatchObject({ roas: 2.28, cpa: 438.6 });
    expect(withAdCost(result, 1)).toBe(result);
    const today = evaluate(baselineFromStatement(now, { rate: null, courierConnected: false }));
    expect(today).toMatchObject({ breakEvenRoas: 2.28, breakEvenCpa: 438.6 });
    expect(explainMetric('breakEvenRoas', now, null, march, 'EGP').addsUp.computed).toBeCloseTo(2.28);
    // At the break-even ROAS nothing is left, and the plan for a profit finds the same spend back.
    const plan = { orders: 1, price: 1000, profitPerOrder: 500, fixedAndOneOff: 0, adCost: 1.14 };
    expect(adPlan({ ...plan, target: { kind: 'adSpend', value: 100 } }).netProfit).toBe(386);
    expect(adPlan({ ...plan, target: { kind: 'netProfit', value: 386 } }).adSpend).toBe(100);
  });

  it('is on the VAT page per platform, or waits for the answer', () => {
    const ads = (over: object) => vatPaidItems({ bills: [], purchases: [], invoices: [], ads: [{ company: 'META', date: '2026-03-31', spend: 100, complete: true, vatPercent: 14, ...over }] }, 100);
    expect(ads({})).toMatchObject([{ source: 'AD_PLATFORM', name: 'Meta ads', amount: 100, vat: 14, missing: null }]);
    expect(ads({ vatPercent: null })).toMatchObject([{ vat: null, missing: 'NOT_SAID' }]);
    expect(ads({ vatPercent: 0, complete: false })).toMatchObject([{ vat: 0, missing: null }]);
    const partly = ads({ complete: false });
    expect(partly).toMatchObject([{ vat: 14, missing: 'FEE_NOT_KNOWN' }]);
    expect(vatPaidTotal(partly, 100)).toMatchObject({ amount: null, knownAmount: 14 });
    expect(ads({ spend: 0 })).toEqual([]);
  });

  it('knows which company an invoice is about', () => {
    expect(['Facebook ads March', 'TikTok', 'Google Ads', 'Google Workspace', 'Metal shelves', 'Bosta fees'].map(vatCompanyIn)).toEqual(['META', 'TIKTOK', 'GOOGLE_ADS', null, null, 'BOSTA']);
  });
});
