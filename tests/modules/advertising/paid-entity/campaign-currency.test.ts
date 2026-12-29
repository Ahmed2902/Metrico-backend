import { describe, expect, it, vi } from 'vitest';

const rates: Record<string, string> = { '2026-03-02': '50', '2026-03-03': '40', '2026-03-09': '60' };
vi.mock('../../../../src/modules/fx/index.js', () => ({
  fxService: { ratesBetween: async () => (date: string) => (rates[date] ? { quality: 'FRESH', rate: rates[date] } : { quality: 'UNAVAILABLE' }) },
}));
const { campaignsInStoreCurrency } = await import('../../../../src/modules/advertising/paid-entity/campaign-currency.js');

const campaign = (id: string, currency: string, spend: number) => ({ entity: { id, metadata: { budgetAmount: 5, budgetMode: 'DAILY' } }, currency, current: { spend, providerRoas: 3 }, comparison: { spend: 1, providerRoas: 2 } }) as never;
const window = { current: { from: '2026-03-09', to: '2026-03-09' }, comparison: { from: '2026-03-02', to: '2026-03-03' } };
const run = (items: never[], days: Array<{ campaignId: string; date: string; currency: string; spend: number }>) =>
  campaignsInStoreCurrency(items, 'EGP', window, new Date('2026-03-10T09:00:00Z'), { campaignDays: async (ids, from, to) => days.filter((d) => ids.includes(d.campaignId) && d.date >= from && d.date <= to) });

describe('campaigns of an account in another currency, for advice', () => {
  it('have their spend at the rate of each day, their own return, and no budget in another currency', async () => {
    const day = (date: string, spend: number) => ({ campaignId: 'usd', date, currency: 'USD', spend });
    const [own, usd] = await run([campaign('egp', 'EGP', 700), campaign('usd', 'USD', 10)], [day('2026-03-02', 2), day('2026-03-03', 1), day('2026-03-09', 10)]);
    expect(own).toMatchObject({ currency: 'EGP', current: { spend: 700 }, entity: { metadata: { budgetAmount: 5 } } });
    expect(usd).toMatchObject({ currency: 'EGP', current: { spend: 600, providerRoas: 3 }, comparison: { spend: 140 }, accountSpend: { current: 10, comparison: 1 }, entity: { metadata: { budgetAmount: null } } });
  });

  it('stay as they were when a day has no rate, so nothing is advised on a part of the spend', async () => {
    const items = [campaign('usd', 'USD', 10)];
    delete rates['2026-03-03'];
    expect(await run(items, [{ campaignId: 'usd', date: '2026-03-03', currency: 'USD', spend: 1 }, { campaignId: 'usd', date: '2026-03-09', currency: 'USD', spend: 9 }])).toEqual(items);
  });
});
