import { describe, expect, it } from 'vitest';

import { evaluateBusinessAlerts, type BusinessAlertInput } from '../../../src/modules/business-alerts/business-alert-rules.js';

const base = (over: Partial<BusinessAlertInput> = {}): BusinessAlertInput => ({
  currency: 'USD',
  orders: { value: 20, previous: 20, changePct: 0 },
  adSpend: { value: 100 },
  blendedRoas: { value: 3 },
  targetRoas: 2,
  products: [],
  ...over,
});
const conditions = (input: BusinessAlertInput) => evaluateBusinessAlerts(input).map((a) => a.condition);

describe('business alerts', () => {
  it('says nothing for a healthy store', () => {
    expect(conditions(base())).toEqual([]);
  });

  it('lists out of stock and low stock products, capped', () => {
    const products = [...Array.from({ length: 7 }, (_, i) => ({ title: `P${i}`, advice: 'RESTOCK' })), { title: 'L', advice: 'RESTOCK_SOON' }, { title: 'Fine', advice: null }];
    const alerts = evaluateBusinessAlerts(base({ products }));
    expect(alerts.map((a) => a.condition)).toEqual(['OUT_OF_STOCK', 'LOW_STOCK']);
    expect(alerts[0]!.items).toHaveLength(5);
    expect(alerts[0]!.headline).toContain('7 products');
  });

  it('flags spend with no orders only when both numbers are known', () => {
    expect(conditions(base({ orders: { value: 0, previous: 3, changePct: -100 }, adSpend: { value: 60 } }))).toContain('SPEND_NO_SALES');
    expect(conditions(base({ orders: { value: null, previous: null, changePct: null }, adSpend: { value: 60 } }))).not.toContain('SPEND_NO_SALES');
    expect(conditions(base({ orders: { value: 0, previous: 3, changePct: -100 }, adSpend: { value: null } }))).not.toContain('SPEND_NO_SALES');
    expect(conditions(base({ orders: { value: 0, previous: 0, changePct: null }, adSpend: { value: 5 } }))).not.toContain('SPEND_NO_SALES');
  });

  it('reports a big drop only when there was enough before to compare', () => {
    expect(conditions(base({ orders: { value: 6, previous: 20, changePct: -70 } }))).toContain('SALES_DROP');
    expect(conditions(base({ orders: { value: 1, previous: 3, changePct: -66 } }))).not.toContain('SALES_DROP');
    expect(conditions(base({ orders: { value: 15, previous: 20, changePct: -25 } }))).not.toContain('SALES_DROP');
  });

  it('judges ROAS only with a known target and enough spend', () => {
    expect(conditions(base({ blendedRoas: { value: 1.2 } }))).toContain('ROAS_BELOW_TARGET');
    expect(conditions(base({ blendedRoas: { value: 1.2 }, targetRoas: null }))).not.toContain('ROAS_BELOW_TARGET');
    expect(conditions(base({ blendedRoas: { value: 1.2 }, adSpend: { value: 30 } }))).not.toContain('ROAS_BELOW_TARGET');
    expect(conditions(base({ blendedRoas: { value: null } }))).not.toContain('ROAS_BELOW_TARGET');
  });
});
