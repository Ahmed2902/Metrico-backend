import { describe, expect, it } from 'vitest';

import { channelTable, funnelLeaks, unfinishedCheckouts } from '../../../src/modules/storefront/funnel-leaks.js';
import type { FunnelRow } from '../../../src/modules/storefront/storefront.model.js';

const row = (channel: string, provider: string | null, paid: boolean, s: number, atc: number, cs: number, ps: number, day = '2026-12-10'): FunnelRow => ({
  day, channel, provider, paid, sessions: s, productViewSessions: s, addToCartSessions: atc, cartViewSessions: atc, checkoutStartedSessions: cs, checkoutCompletedSessions: ps, purchaseSessions: ps, purchaseOrders: ps,
});
const days = ['2026-12-10'];
const meta = (atc = 50) => row('PAID_SOCIAL', 'META', true, 1000, atc, 25, 10, days[0]);
const direct = row('DIRECT', null, false, 1000, 150, 75, 50);

describe('funnel leaks (AHM-307)', () => {
  it('ranks the source that converts below the store average, with orders lost on a known fixture', () => {
    const out = funnelLeaks([meta(), direct], [meta(100), direct], days, days);
    expect(out.ranked).toHaveLength(1);
    const top = out.ranked[0]!;
    expect(top.source.label).toBe('Meta ads');
    expect(top.step).toBe('VISIT_TO_CART');
    expect(top.storeRate).toBe(0.1);
    expect(top.rate).toBe(0.05);
    expect(top.ordersLost).toBe(1.5);
    expect(top.ordersLostVsPrevious).toBe(1.5);
  });

  it('never ranks a source with too few visits at a step, and counts it', () => {
    const out = funnelLeaks([meta(), direct], null, days, days);
    // Meta has only 25 checkouts, below the 30-visit minimum for the checkout-to-order step.
    expect(out.ranked.some((r) => r.step === 'CHECKOUT_TO_ORDER' && r.source.label === 'Meta ads')).toBe(false);
    expect(out.hiddenForTooFewVisits).toBe(1);
    expect(out.ranked[0]?.ordersLostVsPrevious).toBeNull();
  });

  it('ranks nothing on an empty store', () => {
    const out = funnelLeaks([], [], days, days);
    expect(out.ranked).toEqual([]);
  });

  it('values unfinished checkouts with the average order value, Unknown when it is Unknown', () => {
    const stages = { sessions: 100, productViewSessions: 90, addToCartSessions: 40, cartViewSessions: 40, checkoutStartedSessions: 20, checkoutCompletedSessions: 8, purchaseSessions: 8 };
    expect(unfinishedCheckouts(stages, null, 500)).toMatchObject({ count: 12, estimatedRevenue: 6000, previousCount: null });
    expect(unfinishedCheckouts(stages, null, null).estimatedRevenue).toBeNull();
  });

  it('groups sources under channels with counts and share of visits', () => {
    const table = channelTable([meta(), direct], days);
    expect(table.map((c) => c.label)).toEqual(['Direct', 'Paid social']);
    expect(table[1]!.addToCart).toEqual({ count: 50, shareOfVisits: 0.05 });
    expect(table[1]!.sources[0]!.label).toBe('Meta ads');
  });
});
