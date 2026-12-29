import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays } from '../../lib/store-dates.js';
import { addDemoAdDay, addDemoAdTotal, demoDayFactor, seedDemoAd, seedDemoCampaign, type DemoAdRows } from './demo.ads.js';

/** What one euro (or dollar) is worth in the demo, about. These rates live in the throwaway demo database only. */
const ABOUT: Record<string, number> = { USD: 1.16, GBP: 0.87, SAR: 4.35, AED: 4.26, EGP: 55, KWD: 0.36, QAR: 4.22 };
const FROM = 45;
const ACCOUNT = { entityId: 'demo-meta-account-abroad', name: 'Meta ads account, abroad' };

/**
 * A second Meta account that bills in another currency, with one small campaign for views and the exchange rates of its days, so the
 * demo shows ad spend converted at the rate of each day. Rates have no weekends, as the real source.
 */
export async function seedDemoAdCurrency(client: PrismaClient, input: {
  store: { id: string; currencyCode: string; ianaTimezone: string; myshopifyDomain: string }; now: Date; today: string; id: (key: string) => string; rows: DemoAdRows;
  /** The spend of an ordinary day, in the store currency. */
  spendPerDay: number;
  product: Parameters<typeof seedDemoAd>[1]['product']; imageUrl: string | null;
}) {
  const { store, now, today, id, rows, spendPerDay, product } = input;
  const currency = store.currencyCode === 'EUR' ? 'USD' : 'EUR';
  const about = store.currencyCode === 'EUR' ? 1 / ABOUT.USD! : (ABOUT[store.currencyCode] ?? 1);
  const rateOf = (day: number) => Math.round(about * (1 + Math.sin(day * 0.35) * 0.006) * 1e6) / 1e6;
  const weekend = (date: string) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
  await client.fxRate.createMany({
    data: Array.from({ length: FROM + 8 }, (_, day) => ({ day, date: addDateDays(today, -day) }))
      .filter(({ day, date }) => day === 0 || !weekend(date))
      .map(({ day, date }) => ({ source: 'frankfurter-v2', base: currency, quote: store.currencyCode, rateDate: new Date(`${date}T00:00:00Z`), rate: rateOf(day), fetchedAt: now })),
  });

  const accountId = id('account:abroad');
  const shared = { id: accountId, storeId: store.id, status: 'ACTIVE', name: ACCOUNT.name, currency, lastSyncedAt: now };
  await client.advertisingAccount.create({ data: { ...shared, provider: 'META', providerEntityId: ACCOUNT.entityId, timezone: store.ianaTimezone } });
  await client.metaAdAccount.create({ data: { ...shared, adConnectionId: id('meta'), selected: true, metaAccountId: ACCOUNT.entityId, timezoneName: store.ianaTimezone } });
  const start = new Date(`${addDateDays(today, -FROM)}T00:00:00Z`);
  const [campaignId, groupId, adId, creativeId] = [id('campaign:abroad'), id('group:abroad'), id('ad:abroad'), id('creative:abroad')];
  await seedDemoCampaign(client, { provider: 'META', accountId, campaignId, groupId, externalId: 'demo-campaign-abroad', groupExternalId: 'demo-group-abroad', name: 'Brand views, abroad', groupName: 'New country', dailyBudget: Math.ceil((spendPerDay / about) * 1.25), start, objective: 'OUTCOME_AWARENESS' });
  await seedDemoAd(client, { provider: 'META', accountId, campaignId, groupId, adId, creativeId, externalId: 'demo-ad-abroad', creativeExternalId: 'demo-creative-abroad', videoId: 'demo-video-abroad', name: 'Our story', landingPageUrl: `https://${store.myshopifyDomain}/`, imageUrl: input.imageUrl, start, product, linked: false });
  for (let day = FROM; day >= 0; day--) {
    const dateText = addDateDays(today, -day);
    const date = new Date(`${dateText}T00:00:00Z`);
    const spend = Math.round((spendPerDay / about) * demoDayFactor(day, 1) * 100) / 100;
    const impressions = Math.round(1500 * demoDayFactor(day, 2));
    const clicks = Math.round(impressions * 0.006);
    // The platform counted no sale from it: it was not made to sell.
    const total = { provider: 'META' as const, accountId, spend, impressions, clicks, conversions: 0, conversionValue: 0 };
    addDemoAdDay(rows, 'META', { ...total, campaignId, groupId, adId, creativeId, date, dateText, currency, frequency: 1.3, hookRate: 0.3, holdRate: 0.4, syncedAt: now });
    addDemoAdTotal(rows, accountId, { ...total, level: 'ACCOUNT' }, { date, dateText, currency, syncedAt: now });
    addDemoAdTotal(rows, campaignId, { ...total, level: 'CAMPAIGN', campaignId }, { date, dateText, currency, syncedAt: now });
    addDemoAdTotal(rows, groupId, { ...total, level: 'GROUP', campaignId, groupId }, { date, dateText, currency, syncedAt: now });
  }
}
