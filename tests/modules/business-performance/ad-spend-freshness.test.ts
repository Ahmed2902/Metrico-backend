import { describe, expect, it, vi } from 'vitest';

import { AdsService } from '../../../src/modules/ads/ads.service.js';
import { adChannelFreshness, adFreshnessNotes, adSpendState, readAdSpend, withUnreadDays } from '../../../src/modules/advertising/read/ad-spend-freshness.js';
import { overviewAdSpend } from '../../../src/modules/analytics/core/overview-ad-spend.js';
import { MoneyService, moneyQuerySchema } from '../../../src/modules/business-performance/money.service.js';
import { MonthPaceService } from '../../../src/modules/business-performance/month-pace.service.js';
import { addDateDays } from '../../../src/lib/store-dates.js';

const CAIRO = 'Africa/Cairo';
const TODAY = '2026-03-20';
/** 03:00 in Cairo on that day (UTC+2 in March). */
const readOn = (date: string) => new Date(`${date}T01:00:00Z`);
const channel = (provider: 'META' | 'TIKTOK' | 'GOOGLE_ADS', readAt: Date | null, connected = true, readFrom: string | null = null) => ({ provider, connected, readAt, readFrom });

describe('how far ad spend is known', () => {
  const state = (readAt: Date | null, connected = true) => adChannelFreshness([channel('META', readAt, connected)], TODAY, CAIRO)[0];

  it('is the full day before the read, in the store time zone', () => {
    expect(state(readOn(TODAY))).toEqual({ provider: 'META', state: 'CURRENT', knownThrough: '2026-03-19', knownFrom: null });
    // 22:30 UTC on 19 March is 00:30 on 20 March in Cairo, so 19 March was over.
    expect(state(new Date('2026-03-19T22:30:00Z'))!.knownThrough).toBe('2026-03-19');
    expect(state(new Date('2026-03-19T21:30:00Z'))!.knownThrough).toBe('2026-03-18');
  });

  it('allows 3 full days missing, and no more', () => {
    // Read on 17 March: 17, 18 and 19 March are missing. Read on 16 March: four days are.
    expect(state(readOn('2026-03-17'))).toMatchObject({ state: 'CURRENT', knownThrough: '2026-03-16' });
    expect(state(readOn('2026-03-16'))).toMatchObject({ state: 'STOPPED', knownThrough: '2026-03-15' });
    expect(state(null)).toEqual({ provider: 'META', state: 'STOPPED', knownThrough: null, knownFrom: null });
    expect(state(readOn('2026-03-01'), false)).toMatchObject({ state: 'DISCONNECTED', knownThrough: '2026-02-28' });
  });

  it('marks only the days of a stopped channel, and keeps the known part', () => {
    const rows = [...['2026-03-15', '2026-03-16', '2026-03-17', '2026-03-21'].map((date) => ({ date, provider: 'TIKTOK' as const, amount: 5, unavailable: 0 })), { date: '2026-03-16', provider: 'META' as const, amount: 3, unavailable: 0 }];
    const channels = adChannelFreshness([channel('META', readOn('2026-03-16')), channel('TIKTOK', readOn(TODAY))], TODAY, CAIRO);
    const marked = withUnreadDays(rows, channels, { from: '2026-03-15', to: '2026-03-21', today: TODAY });
    // Known through 15 March. 21 March is still ahead: nothing is expected to be known about it.
    expect(marked.filter((r) => r.provider === 'META').map((r) => [r.date, r.amount, r.unavailable])).toEqual([['2026-03-16', 3, 1], ['2026-03-17', 0, 1], ['2026-03-18', 0, 1], ['2026-03-19', 0, 1], ['2026-03-20', 0, 1]]);
    expect(marked.filter((r) => r.provider === 'TIKTOK').every((r) => r.unavailable === 0)).toBe(true);
    expect(rows[4]!.unavailable).toBe(0);
  });

  it('says nothing about a period that ends before the last read', () => {
    const channels = adChannelFreshness([channel('META', readOn('2026-02-10'))], TODAY, CAIRO);
    expect(adFreshnessNotes(channels, '2026-02-01', '2026-02-09')).toEqual([]);
    expect(adFreshnessNotes(channels, '2026-02-01', '2026-02-10')).toMatchObject([{ code: 'AD_SPEND_STOPPED', provider: 'META', date: '2026-02-09' }]);
  });
});

describe('the profit statement and the month pace', () => {
  const NOW = () => new Date('2026-03-20T10:00:00Z');
  type Spend = Array<{ date: string; provider: string; amount: number; unavailable: number }>;
  /** One order of 100 a day without any cost, and what the ad service answers. */
  function setup(flag: boolean, channels: Array<ReturnType<typeof channel>>, spend: Spend) {
    const dailySpend = vi.fn(async (_store: string, from: string, to: string) => ({
      connectedProviders: channels.filter((c) => c.connected).map((c) => c.provider), accountCount: channels.length, syncedAt: null, blocked: null, channels,
      days: spend.filter((s) => s.date >= from && s.date <= to),
    }));
    const zero = { amount: 0, known: 1, total: 1 };
    const service = new MoneyService(
      { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: CAIRO }), courierCash: async () => [], vatInPrices: async () => ({ orders: 0, amount: 0 }), firstOrderAt: async () => null, gatewayCash: async () => ({ connected: false, rows: [] }) } as never,
      { returnLossByDay: async () => ({ days: new Map(), pending: 0 }) } as never,
      undefined, undefined,
      { operating: async () => ({ days: [], unavailable: [] }) } as never,
      { dailySpend } as never, NOW, { connectedSince: async () => null } as never, { isEnabled: async () => flag },
    );
    vi.spyOn(service, 'orderLevel').mockImplementation(async (_store, from, to) => {
      const rows = [];
      for (let date = from; date <= to; date = addDateDays(date, 1)) rows.push({ orderId: date, date, gaps: { unitsWithoutCost: 0, unreadableLines: 0, refundsWithoutProduct: 0 }, returnLossUnknown: false, returnLossRecognised: 0, returnShipping: undefined, money: { date, grossSales: { amount: 100, known: 1, total: 1 }, discounts: zero, refunds: zero, shippingCharged: zero, shippingCost: zero, shippingSource: 'MERCHANT_RULE', paymentFeesActual: { amount: 0, known: 0, total: 0 }, paymentFeesEstimated: zero, cogsUnit: zero, cogsCustom: { amount: 0, known: 0, total: 0 }, otherCosts: {}, otherCostsUnknown: 0, otherCostsTotal: 0 } });
      return { rows, shipping: { courierConnected: false, rows: [] }, counts: { total: rows.length, cancelled: 0, otherCurrency: 0, counted: rows.length }, truncated: false } as never;
    });
    const read = (from: string, to: string) => service.read('s1', moneyQuerySchema.parse({ from, to, groupBy: 'day', compare: 'false' }));
    const ads = new AdsService(
      { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: CAIRO }), firstPartyResults: async () => ({ rows: [], totalOrders: 0, ordersWithEvidence: 0 }), courierConnected: async () => false } as never,
      { dailySpend, read: async () => ({ accounts: [], providerEvidence: [], dataQuality: { items: [] } }) } as never, {} as never, {} as never, NOW, {} as never, { isEnabled: async () => flag },
    );
    return { service, read, dailySpend, ads };
  }
  const spent = (provider: string, from: string, to: string, amount = 20): Spend => {
    const out: Spend = [];
    for (let date = from; date <= to; date = addDateDays(date, 1)) out.push({ date, provider, amount, unavailable: 0 });
    return out;
  };
  const codes = (answer: { dataQuality: Array<{ code: string }> }) => answer.dataQuality.map((q) => q.code).filter((c) => c.startsWith('AD_'));

  it('a channel read lately: the numbers stay, and the answer says up to which day', async () => {
    // 11 to 20 March: 10 days of 100, and 9 days of 20 read. 1,000 - 180 = 820.
    const answer = await setup(true, [channel('META', readOn(TODAY))], spent('META', '2026-03-11', '2026-03-19')).read('2026-03-11', TODAY);
    expect(answer.total.netProfit).toMatchObject({ amount: 820, state: 'KNOWN' });
    expect(answer.adChannels).toEqual([{ provider: 'META', state: 'CURRENT', knownThrough: '2026-03-19', knownFrom: null }]);
    expect(answer.dataQuality).toContainEqual({ code: 'AD_SPEND_NOT_READ_YET', severity: 'INFO', provider: 'META', date: '2026-03-19', message: 'Meta spend is known up to 2026-03-19. Later spend is not in these numbers yet, so profit can still go down.' });
  });

  it('a channel that stopped, or was never read: spend is partly known and net profit is Unknown, never too high', async () => {
    // Read last on 15 March: 11 to 14 March are known, 80. The six days after are not free.
    const stopped = await setup(true, [channel('META', readOn('2026-03-15')), channel('TIKTOK', readOn(TODAY))], [...spent('META', '2026-03-11', '2026-03-14'), ...spent('TIKTOK', '2026-03-11', '2026-03-19', 1)]).read('2026-03-11', TODAY);
    expect(stopped.total.adSpend).toMatchObject({ amount: null, knownAmount: 89, state: 'PARTIAL' });
    expect(stopped.total.adSpend.byChannel.TIKTOK).toMatchObject({ amount: 9, state: 'KNOWN' });
    expect(stopped.total.netProfit.amount).toBeNull();
    expect(stopped.buckets.map((b) => b.statement.adSpend.amount)).toEqual([21, 21, 21, 21, null, null, null, null, null, null]);
    expect(codes(stopped)).toEqual(['AD_SPEND_STOPPED', 'AD_SPEND_NOT_READ_YET']);
    const never = await setup(true, [channel('META', null)], []).read('2026-03-19', TODAY);
    expect(never.total.netProfit.amount).toBeNull();
  });

  it('days before the first import are Unknown, not free: no profit is made up and nothing is said to have risen', async () => {
    // Meta was first read from 11 March. 11 to 20 March: 1,000 - 9 x 20 = 820. The ten days before have sales, and ad spend nobody read.
    const t = setup(true, [channel('META', readOn(TODAY), true, '2026-03-11')], spent('META', '2026-03-11', '2026-03-19'));
    const answer = await t.service.read('s1', moneyQuerySchema.parse({ from: '2026-03-11', to: TODAY, groupBy: 'day' }));
    expect(answer.total.netProfit).toMatchObject({ amount: 820, state: 'KNOWN' });
    expect(codes(answer)).toEqual(['AD_SPEND_NOT_READ_YET']);
    expect(answer.comparison!.total.adSpend.amount).toBeNull();
    expect(answer.comparison!.total.netProfit.amount).toBeNull();
    expect(answer.comparison!.changes.adSpend).toBeNull();
    expect(answer.comparison!.changes.netProfit).toBeNull();
    expect(answer.comparison!.why.join(' ')).not.toContain('Ad spend rose');
    // A period over the edge: 9 and 10 March are Unknown, the known part stays, and the answer says from which day.
    const edge = await t.read('2026-03-09', '2026-03-12');
    expect(edge.buckets.map((b) => b.statement.adSpend.amount)).toEqual([null, null, 20, 20]);
    expect(edge.total.adSpend).toMatchObject({ amount: null, knownAmount: 40, state: 'PARTIAL' });
    expect(edge.dataQuality).toContainEqual({ code: 'AD_SPEND_NOT_KNOWN_BEFORE', severity: 'WARNING', provider: 'META', date: '2026-03-11', message: 'Meta spend is known from 2026-03-11. The days before it were never read, so they are Unknown, not zero.' });
    // Starting on the first day read, or with the flag off, nothing changes.
    expect((await t.read('2026-03-11', '2026-03-12')).total.netProfit.amount).toBe(160);
    expect((await setup(false, [channel('META', readOn(TODAY), true, '2026-03-11')], []).read('2026-03-09', '2026-03-10')).total.netProfit.amount).toBe(200);
  });

  it('a period that ends before the last read is untouched, however old that read is', async () => {
    const answer = await setup(true, [channel('META', readOn('2026-02-10'))], spent('META', '2026-02-01', '2026-02-09')).read('2026-02-01', '2026-02-09');
    expect(answer.total.netProfit).toMatchObject({ amount: 720, state: 'KNOWN' });
    expect(codes(answer)).toEqual([]);
  });

  it('a disconnected channel keeps the spend it had, and does not make profit Unknown for ever', async () => {
    const t = setup(true, [channel('TIKTOK', readOn('2026-03-14'), false)], spent('TIKTOK', '2026-03-11', '2026-03-13'));
    const answer = await t.read('2026-03-11', TODAY);
    expect(t.dailySpend).toHaveBeenCalledWith('s1', '2026-03-11', TODAY, { includeDisconnected: true });
    expect(answer.total.netProfit).toMatchObject({ amount: 940, state: 'KNOWN' });
    expect(answer.total.adSpend.notes).not.toContain('NO_AD_CHANNEL_CONNECTED');
    expect(answer.dataQuality).toContainEqual(expect.objectContaining({ code: 'AD_CHANNEL_DISCONNECTED', message: 'TikTok is disconnected. The spend read for every account it had stays counted, up to 2026-03-13. Spend after that is not counted.' }));
  });

  it('no channel ever connected: spend is a known 0', async () => {
    const answer = await setup(true, [], []).read('2026-03-19', TODAY);
    expect(answer.total.adSpend).toMatchObject({ amount: 0, notes: ['NO_AD_CHANNEL_CONNECTED'] });
    expect(answer.total.netProfit.amount).toBe(200);
    expect(answer.adChannels).toEqual([]);
  });

  it('with the flag off nothing changes', async () => {
    const t = setup(false, [channel('META', readOn('2026-03-15'))], spent('META', '2026-03-11', '2026-03-14'));
    const answer = await t.read('2026-03-11', TODAY);
    expect(t.dailySpend).toHaveBeenCalledWith('s1', '2026-03-11', TODAY, { includeDisconnected: false });
    expect(answer.total.netProfit.amount).toBe(920);
    expect(answer.adChannels).toBeNull();
    expect(codes(answer)).toEqual([]);
  });

  it('the Ads overview gives each channel its Money line: read, stopped and disconnected', async () => {
    const channels = [channel('META', readOn('2026-03-15')), channel('GOOGLE_ADS', readOn(TODAY)), channel('TIKTOK', readOn('2026-03-14'), false)];
    const spend = [...spent('META', '2026-03-11', '2026-03-14'), ...spent('GOOGLE_ADS', '2026-03-11', '2026-03-19', 1), ...spent('TIKTOK', '2026-03-11', '2026-03-13', 5)];
    const t = setup(true, channels, spend);
    const [money, ads] = [await t.read('2026-03-11', TODAY), await t.ads.overview('s1', { from: '2026-03-11', to: TODAY, days: 30 })];
    const line = (provider: string) => ads.channels.find((c) => c.provider === provider)!;
    // By hand: Meta 4 x 20 known of an unknown whole, Google 9 x 1, TikTok 3 x 5.
    expect(line('META').spend).toMatchObject({ amount: null, knownAmount: 80, state: 'PARTIAL' });
    expect(line('GOOGLE_ADS').spend).toMatchObject({ amount: 9, state: 'KNOWN' });
    expect(line('TIKTOK')).toMatchObject({ connected: false, spend: { amount: 15, state: 'KNOWN' } });
    for (const c of ads.channels) expect(c.spend).toMatchObject({ amount: money.total.adSpend.byChannel[c.provider].amount, knownAmount: money.total.adSpend.byChannel[c.provider].knownAmount, state: money.total.adSpend.byChannel[c.provider].state });
    expect(ads.spend).toMatchObject({ amount: null, knownAmount: 104, state: 'PARTIAL' });
    expect(money.total.adSpend).toMatchObject({ amount: null, knownAmount: 104 });
    expect(line('META').dataQuality.items).toMatchObject([{ code: 'AD_SPEND_STOPPED', status: 'WARNING' }]);
    // Only a disconnected channel left: not "no ad account", and its spend still matches.
    const gone = await setup(true, [channels[2]!], spend.filter((s) => s.provider === 'TIKTOK')).ads.overview('s1', { from: '2026-03-11', to: TODAY, days: 30 });
    expect(gone).toMatchObject({ state: 'OK', spend: { amount: 15, state: 'KNOWN' } });
  });

  it('the analytics overview gives the spend of the Money line: read, stopped, disconnected, never connected, flag off', async () => {
    const day = { from: '2026-03-11', to: TODAY };
    const meta = spent('META', '2026-03-11', '2026-03-14');
    const tiktok = spent('TIKTOK', '2026-03-11', '2026-03-13', 5);
    const cases: Array<[boolean, Array<ReturnType<typeof channel>>, Spend, { amount: number | null; known: number }]> = [
      [true, [channel('META', readOn(TODAY))], spent('META', '2026-03-11', '2026-03-19'), { amount: 180, known: 180 }],
      // Read last for 14 March: 80 is known, the whole is not.
      [true, [channel('META', readOn('2026-03-15'))], meta, { amount: null, known: 80 }],
      [true, [channel('TIKTOK', readOn('2026-03-14'), false)], tiktok, { amount: 15, known: 15 }],
      // Read every day and no ad ran: 0 is known, on both.
      [true, [channel('META', readOn(TODAY))], [], { amount: 0, known: 0 }],
      [true, [channel('META', null)], [], { amount: null, known: 0 }],
      [false, [channel('META', readOn('2026-03-15'))], meta, { amount: 80, known: 80 }],
    ];
    for (const [flag, channels, spend, wanted] of cases) {
      const t = setup(flag, channels, spend);
      const line = (await t.read(day.from, day.to)).total.adSpend;
      const read = await readAdSpend({ advertising: { dailySpend: t.dailySpend } as never, flags: { isEnabled: async () => flag } }, 's1', { from: '2026-03-01', to: TODAY, today: TODAY, timeZone: CAIRO });
      const overview = overviewAdSpend(read, { current: { fromDate: day.from, toDate: day.to }, comparison: { fromDate: '2026-03-01', toDate: '2026-03-10' } } as never);
      expect([line.amount, line.knownAmount]).toEqual([wanted.amount, wanted.known]);
      expect([overview.current.evidenceAvailable ? overview.current.spend : null, overview.current.evidenceAvailable ? overview.current.spend : (overview.current.knownSpend ?? 0)]).toEqual([wanted.amount, wanted.known]);
      expect(overview.sources).toEqual(channels.map((c) => c.provider));
    }
  });

  it('the overview by day: 0 on a day without ads, no value on a day not read yet or not read any more', async () => {
    const byDay = async (channels: Array<ReturnType<typeof channel>>) => {
      const read = await readAdSpend({ advertising: { dailySpend: setup(true, channels, spent('META', '2026-03-11', '2026-03-12')).dailySpend } as never, flags: { isEnabled: async () => true } }, 's1', { from: '2026-03-11', to: TODAY, today: TODAY, timeZone: CAIRO });
      const days = overviewAdSpend(read, { current: { fromDate: '2026-03-16', toDate: TODAY }, comparison: { fromDate: '2026-03-11', toDate: '2026-03-15' } } as never).byDay;
      return ['2026-03-12', '2026-03-13', '2026-03-19', TODAY].map((date) => days.get(date) ?? null);
    };
    expect(await byDay([channel('META', readOn(TODAY))])).toEqual([20, 0, 0, null]);
    // TikTok has never been read, so nothing can be said about any day.
    expect(await byDay([channel('META', readOn(TODAY)), channel('TIKTOK', null)])).toEqual([null, null, null, null]);
  });

  it('the overview by day keeps what was read of a day that is not whole, and says which channel stopped', async () => {
    const channels = [channel('META', readOn(TODAY)), channel('TIKTOK', null)];
    const read = await readAdSpend({ advertising: { dailySpend: setup(true, channels, spent('META', '2026-03-11', '2026-03-12')).dailySpend } as never, flags: { isEnabled: async () => true } }, 's1', { from: '2026-03-11', to: '2026-03-14', today: TODAY, timeZone: CAIRO });
    const overview = overviewAdSpend(read, { current: { fromDate: '2026-03-11', toDate: '2026-03-14' }, comparison: { fromDate: '2026-03-07', toDate: '2026-03-10' } } as never);
    expect([overview.byDay.get('2026-03-11'), overview.knownByDay.get('2026-03-11'), overview.knownByDay.get('2026-03-14')]).toEqual([null, 20, 0]);
    expect(overview.current.missing).toEqual([{ code: 'ADS_STOPPED', count: null, fixPath: '/app/integrations#tiktok-integration' }]);
  });

  it('a stored answer gets a new key when a channel stops, and none while the flag is off', async () => {
    const state = (flag: boolean, channels: Array<ReturnType<typeof channel>>, now = NOW()) => adSpendState({ advertising: { adChannels: async () => ({ channels, timeZone: CAIRO }) }, flags: { isEnabled: async () => flag } }, 's1', now);
    const channels = [channel('TIKTOK', readOn(TODAY)), channel('META', readOn('2026-03-17'))];
    expect(await state(false, channels)).toBe('');
    expect(await state(true, channels)).toBe('ads:META=CURRENT,TIKTOK=CURRENT');
    // The next day nothing was read and no data changed, but Meta has stopped.
    expect(await state(true, channels, new Date('2026-03-21T10:00:00Z'))).toBe('ads:META=STOPPED@2026-03-16,TIKTOK=CURRENT');
    expect(await state(true, [channel('META', null)])).toBe('ads:META=STOPPED@never');
  });

  it('the Ads overview is as before with the flag off', async () => {
    const t = setup(false, [channel('META', readOn('2026-03-15'))], spent('META', '2026-03-11', '2026-03-14'));
    const ads = await t.ads.overview('s1', { from: '2026-03-11', to: TODAY, days: 30 });
    expect(ads.spend).toMatchObject({ amount: 80, state: 'KNOWN' });
    expect(ads.channels.every((c) => c.dataQuality.items.length === 0)).toBe(true);
  });

  // At noon in Cairo: half of today is still to come.
  const pace = (service: MoneyService) => new MonthPaceService(service, { read: async () => ({ sections: {} }) } as never, NOW).read('s1');

  it('month pace expects the days that were not read at the pace, not at 0', async () => {
    // Read on 18 March: 18 and 19 March are missing. 17 days of 20 = 340 so far. Pace 20: 2 missing days, half of today and 11 to come, 13.5 x 20 = 270.
    const { service } = setup(true, [channel('META', readOn('2026-03-18'))], spent('META', '2026-01-01', '2026-03-17'));
    const out = await pace(service);
    if (out.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(out.adSpendKnownThrough).toBe('2026-03-17');
    expect(out.adSpend).toEqual({ actual: 340, projected: 610 });
    // 20 days of 100 less 340 = 1,660 so far. 11.5 days of 80 to come, less 40 for the two missing days: 2,540. By hand: 31.5 x 100 - 610.
    expect(out.contributionAfterAds).toEqual({ actual: 1660, projected: 2540 });
    expect(out.sales.projected).toBe(3150);
  });

  it('month pace adds only what the unread channel misses, not the spend of the channel that was read', async () => {
    // Meta 20 a day, read to 19 March. TikTok 10 a day, read on 18 March, when 4 of that day was already in. So far 19 x 20 + 17 x 10 + 4 = 554.
    // Missing: 6 of 18 March and 10 of 19 March. 11.5 days to come at 30 = 345. 554 + 16 + 345 = 915, which is 30.5 days of 30.
    const spend = [...spent('META', '2026-01-01', '2026-03-19'), ...spent('TIKTOK', '2026-01-01', '2026-03-17', 10), ...spent('TIKTOK', '2026-03-18', '2026-03-18', 4)];
    const out = await pace(setup(true, [channel('META', readOn(TODAY)), channel('TIKTOK', readOn('2026-03-18'))], spend).service);
    if (out.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(out.adSpendKnownThrough).toBe('2026-03-17');
    expect(out.adSpend).toEqual({ actual: 554, projected: 915 });
    // 20 days of 100 less 554 = 1,446 so far. 31.5 x 100 - 915 = 2,235.
    expect(out.contributionAfterAds).toEqual({ actual: 1446, projected: 2235 });
  });

  it('month pace is the same as before when only today is missing, and has no profit when a channel stopped', async () => {
    const spend = spent('META', '2026-01-01', '2026-03-19');
    const [on, off] = [await pace(setup(true, [channel('META', readOn(TODAY))], spend).service), await pace(setup(false, [channel('META', readOn(TODAY))], spend).service)];
    expect(on).toEqual(off);
    const stopped = await pace(setup(true, [channel('META', readOn('2026-03-10'))], spent('META', '2026-01-01', '2026-03-09')).service);
    if (stopped.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(stopped.adSpend).toEqual({ actual: null, projected: null });
    expect(stopped.netProfit.projected).toBeNull();
    expect(stopped.sales.projected).toBe(3150);
  });
});
