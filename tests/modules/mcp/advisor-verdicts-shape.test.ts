import { describe, expect, it } from 'vitest';

import { shapeVerdictsForApp } from '../../../src/modules/mcp/advisor.routes.js';

const campaign = { provider: 'META', campaignId: 'c1', name: 'Spring', currency: 'USD', verdict: 'SCALE', rule: 'ROAS above target', numbers: { spend: 120, providerRoas: 3.1, previousProviderRoas: 2.4 } };
const product = { productId: 'p1', title: 'Mug', verdict: 'STAR', rule: 'Top margin', numbers: {} };

describe('shapeVerdictsForApp', () => {
  it('always returns items as an array, taken from campaigns for the campaigns scope', () => {
    const shaped = shapeVerdictsForApp('campaigns', { days: 30, targets: { targetRoas: 2 }, products: null, campaigns: { available: true, data: [campaign] }, note: 'n' });
    expect(shaped.items).toEqual([campaign]);
    expect(shaped.unavailableReason).toBeNull();
    expect(shaped.products).toEqual([]);
  });

  it('takes products for the products scope', () => {
    const shaped = shapeVerdictsForApp('products', { days: 7, targets: null, products: { available: true, data: [product] }, campaigns: null });
    expect(shaped.items).toEqual([product]);
  });

  it('keeps campaigns in items and products beside them for all', () => {
    const shaped = shapeVerdictsForApp('all', { days: 30, targets: null, products: { available: true, data: [product] }, campaigns: { available: true, data: [campaign] } });
    expect(shaped.items).toEqual([campaign]);
    expect(shaped.products).toEqual([product]);
  });

  it('says why a part could not be read instead of returning a bare empty list', () => {
    const shaped = shapeVerdictsForApp('campaigns', { days: 30, targets: null, products: null, campaigns: { available: false, reason: 'Ad data is not available yet' } });
    expect(shaped.items).toEqual([]);
    expect(shaped.unavailableReason).toBe('Ad data is not available yet');
  });

  it('never throws on an empty or malformed result', () => {
    expect(shapeVerdictsForApp('campaigns', undefined).items).toEqual([]);
    expect(shapeVerdictsForApp('all', {}).items).toEqual([]);
  });
});
