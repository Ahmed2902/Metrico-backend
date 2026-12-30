import { describe, expect, it, vi } from 'vitest';

import { matchRule } from '../../../src/modules/audit/audit.catalogue.js';
import { closingChanges, closingChecklist, closingFingerprint, type ClosedFigures } from '../../../src/modules/business-performance/month-closing.js';
import { closeMonthSchema, MonthClosingService, reopenMonthSchema } from '../../../src/modules/business-performance/month-closing.service.js';
import { profitAndLossMonthsQuerySchema, ProfitAndLossService } from '../../../src/modules/business-performance/profit-and-loss.service.js';
import type { PnlFigure } from '../../../src/modules/business-performance/profit-and-loss.js';
import { buildMoneyStatement } from '../../../src/modules/business-performance/money-statement.js';
import { profitAndLossView } from '../../../src/modules/reports/index.js';

const line = (key: string, amount: number | null, over: Partial<PnlFigure> = {}): PnlFigure =>
  ({ key, label: key, section: 'SALES', kind: 'LINE', sign: 1, id: null, amount, knownAmount: amount ?? 0, state: amount === null ? 'PARTIAL' : 'KNOWN', missing: [], notes: [], category: null, ...over }) as PnlFigure;
const net = (amount: number | null, missing: PnlFigure['missing'] = []) => line('netProfit', amount, { section: 'EXPENSES', kind: 'TOTAL', sign: 0, missing });
const rules = { contract: 1, orderDiscountNet: true, salesWithoutTax: true, adSpendFreshness: true, expenses: true };
const figures = (lines: PnlFigure[], over: Partial<ClosedFigures> = {}): ClosedFigures =>
  ({ lines, orders: { counted: 2, cancelled: 0, otherCurrency: 0 }, revenue: { basis: 'ORDER_PLACED', assumed: true, note: 'n' }, versions: rules, dataQuality: [], ...over });

describe('the checklist', () => {
  const read = (lines: PnlFigure[], shopifyReadThrough: string | null = '2026-04-01') => closingChecklist({ month: '2026-03', to: '2026-03-31', lines, shopifyReadThrough });

  it('what is missing in the net profit needs a yes, a note is only to know', () => {
    const items = read([
      line('returnLosses', 5, { notes: [{ code: 'RETURNS_NOT_CONFIRMED', amount: 7 }] }),
      line('ads:META', 5, { section: 'ADS', notes: [{ code: 'ADS_KNOWN_UP_TO', date: '2026-03-29' }] }),
      line('expense:Rent', 1, { section: 'EXPENSES' }),
      net(null, [{ code: 'PRODUCT_COST', count: 3, fixPath: '/x' }]),
    ]);
    expect(items.map((i) => [i.code, i.needsAccept, i.count, i.amount ?? i.date ?? null])).toEqual([['PRODUCT_COST', true, 3, null], ['RETURNS_NOT_CONFIRMED', false, null, 7], ['ADS_KNOWN_UP_TO', true, null, '2026-03-29']]);
  });

  it('Shopify has to be read after the month ended, and a month without expenses is said', () => {
    expect(read([net(1)]).map((i) => i.code)).toEqual(['NO_EXPENSES']);
    expect(read([net(1)], '2026-03-31')[0]).toMatchObject({ code: 'SHOPIFY_NOT_READ', date: '2026-03-31', needsAccept: true });
    expect(read([net(1)], null)[0]).toMatchObject({ code: 'SHOPIFY_NOT_READ', needsAccept: true });
  });
});

describe('what changed since', () => {
  it('lists only lines that differ, a line one side has not was 0, and Unknown has no difference', () => {
    const closed = [line('grossSales', 100), line('refunds', 0.1 + 0.2, { sign: -1 }), line('costs', null), line('expense:Old', 10, { section: 'EXPENSES', sign: -1 }), net(90)];
    const now = [line('grossSales', 100), line('refunds', 0.3, { sign: -1 }), line('costs', 4), line('expense:New', 5, { section: 'EXPENSES', sign: -1 }), net(80.25)];
    expect(closingChanges(closed, now, 100).map((c) => [c.key, c.closed, c.now, c.difference])).toEqual([
      ['costs', null, 4, null], ['expense:New', 0, 5, 5], ['expense:Old', 10, 0, -10], ['netProfit', 90, 80.25, -9.75],
    ]);
    expect(closingChanges(now, now, 100)).toEqual([]);
  });

  it('the fingerprint follows the figures, the rules and the checklist', () => {
    const print = (f: ClosedFigures, items = closingChecklist({ month: '2026-03', to: '2026-03-31', lines: f.lines, shopifyReadThrough: '2026-04-02' })) => closingFingerprint({ currency: 'EGP', figures: f, items, unit: 100 });
    const base = print(figures([net(1)]));
    expect(print(figures([net(1.001)]))).toBe(base);
    const others = [print(figures([net(1.01)])), print(figures([net(null)])), print(figures([net(1)], { versions: { ...rules, salesWithoutTax: false } })), print(figures([net(1)], { orders: { counted: 3, cancelled: 0, otherCurrency: 0 } })), print(figures([net(1)]), [])];
    expect(new Set([base, ...others]).size).toBe(6);
  });
});

describe('closing and opening again', () => {
  const setup = (over: { lines?: PnlFigure[]; complete?: boolean; on?: boolean; closed?: boolean; taken?: boolean } = {}) => {
    let rows = over.closed ? [{ version: 1, currencyCode: 'EGP', closedAt: new Date(0), closedBy: 'A', acceptedMissing: false, figures: figures([net(1)]), reopenedAt: null as Date | null, reopenedBy: null, reopenReason: null }] : [];
    const live = vi.fn(async () => ({ currency: 'EGP', timezone: 'Africa/Cairo', range: { from: '2026-03-01', to: '2026-03-31' }, complete: over.complete ?? true, figures: figures(over.lines ?? [line('netSales', 5), net(1)]) }));
    const close = vi.fn(async (input: { figures: ClosedFigures; acceptedMissing: boolean }) => {
      if (over.taken) return false;
      rows = [{ version: 1, currencyCode: 'EGP', closedAt: new Date(0), closedBy: 'A', reopenedAt: null, reopenedBy: null, reopenReason: null, figures: input.figures, acceptedMissing: input.acceptedMissing }];
      return true;
    });
    const reopen = vi.fn(async () => rows.splice(0).length > 0);
    const service = new MonthClosingService({ live } as never, { history: async () => rows, shopifyReadAt: async () => new Date('2026-04-02T10:00:00Z'), close, reopen } as never, { isEnabledOrThrow: async () => over.on ?? true });
    return { service, live, close };
  };
  const month = { month: '2026-03' };

  it('closes what was looked at, and refuses other figures', async () => {
    const { service, close } = setup();
    const open = await service.read('s', month);
    expect(open).toMatchObject({ status: 'OPEN', needsAccept: false, netSales: { amount: 5 }, netProfit: { amount: 1 } });
    await expect(service.close('s', 'u', { ...month, fingerprint: '0'.repeat(32), acceptMissing: true })).rejects.toMatchObject({ statusCode: 409, code: 'MONTH_FIGURES_CHANGED' });
    expect(close).not.toHaveBeenCalled();
    expect(await service.close('s', 'u', { ...month, fingerprint: open.fingerprint!, acceptMissing: true })).toMatchObject({ status: 'CLOSED', checklist: null, history: [{ netProfit: { amount: 1 } }] });
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ storeId: 's', userId: 'u', acceptedMissing: false }));
  });

  it('with something missing it needs a yes, and Unknown stays Unknown', async () => {
    const { service } = setup({ lines: [line('netSales', 5), net(null, [{ code: 'PRODUCT_COST', count: 1, fixPath: '/x' }])] });
    const fingerprint = (await service.read('s', month)).fingerprint!;
    await expect(service.close('s', null, { ...month, fingerprint, acceptMissing: false })).rejects.toMatchObject({ code: 'MONTH_HAS_MISSING' });
    expect((await service.close('s', null, { ...month, fingerprint, acceptMissing: true })).history[0]).toMatchObject({ acceptedMissing: true, netProfit: { amount: null, state: 'PARTIAL' } });
  });

  it('refuses a month that is not over, one closed by someone else, and opening one that is not closed', async () => {
    const running = setup({ complete: false }).service;
    expect(await running.read('s', month)).toMatchObject({ status: 'NOT_OVER', fingerprint: null });
    await expect(running.close('s', null, { ...month, fingerprint: '0'.repeat(32), acceptMissing: true })).rejects.toMatchObject({ code: 'MONTH_NOT_OVER' });
    const { service } = setup({ taken: true });
    await expect(service.close('s', null, { ...month, fingerprint: (await service.read('s', month)).fingerprint!, acceptMissing: false })).rejects.toMatchObject({ code: 'MONTH_ALREADY_CLOSED' });
    await expect(service.reopen('s', null, { ...month, reason: 'x' })).rejects.toMatchObject({ code: 'MONTH_NOT_CLOSED' });
    expect(await setup({ closed: true }).service.reopen('s', null, { ...month, reason: 'x' })).toMatchObject({ status: 'OPEN' });
  });

  it('is not there with the flag off', async () => {
    const { service, live } = setup({ on: false });
    await expect(service.read('s', month)).rejects.toMatchObject({ statusCode: 404 });
    expect(live).not.toHaveBeenCalled();
  });

  it('takes nothing else in the body, and a reason with words', () => {
    expect(closeMonthSchema.safeParse({ ...month, fingerprint: '0'.repeat(32), storeId: 'x' }).success).toBe(false);
    expect(reopenMonthSchema.safeParse({ ...month, reason: '   ' }).success).toBe(false);
  });

  it('the audit history has the month and never the reason', () => {
    for (const path of ['closing', 'closing/reopen']) {
      const { rule } = matchRule('POST', `/business-performance/profit-and-loss/${path}`)!;
      expect(rule).toMatchObject({ action: 'cost.month_closing_changed', pick: ['month'] });
      const summary = rule.summary({ groups: {}, body: { ...month, reason: 'private' } });
      expect(summary).toContain('March 2026');
      expect(summary).not.toContain('private');
    }
  });
});

describe('the statement of a closed month', () => {
  const empty = () => buildMoneyStatement({ from: '2026-01-01', to: '2026-01-31', groupBy: 'month', orders: [], days: [], noAdChannels: true, connectedChannels: [], withoutTax: true }).total;
  const setup = (closed: Record<string, { figures: ClosedFigures; currencyCode?: string }>, on = true) => {
    const period = vi.fn(async (..._range: unknown[]) => ({ total: empty(), rows: [], days: [], moneyOrders: [], noAdChannels: true, connectedChannels: [], withoutTax: true, quality: [], counts: { counted: 0, cancelled: 0, otherCurrency: 0 }, truncated: false, taxNotRead: 0, ads: { blocked: null }, adChannels: null, pendingReturnLoss: 0, shipping: { courierConnected: false } }));
    const inForce = vi.fn(async (_s: string, months: string[]) => new Map(months.filter((m) => closed[m]).map((m) => [m, { month: m, version: 1, currencyCode: 'EGP', closedAt: new Date('2026-03-02T00:00:00Z'), acceptedMissing: false, ...closed[m]! }])));
    const service = new ProfitAndLossService(
      { period, defaultBasis: async () => 'ORDER_PLACED' } as never, { groups: async () => [], groupItems: async () => [] } as never, { cashOnly: async () => null } as never,
      { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), firstOrderAt: async () => new Date('2026-01-10T10:00:00Z') } as never,
      { isEnabledOrThrow: async (_s: string, key: string) => key !== 'month-closing' || on }, async () => ({ discountNet: true, withoutTax: true }), () => new Date('2026-03-15T12:00:00Z'), undefined, { inForce },
    );
    return { service, period, inForce };
  };
  const closed = { figures: figures([line('grossSales', 50), net(50)]) };

  it('shows the closed figures, what is different now, and the live ones when asked', async () => {
    const { service } = setup({ '2026-02': closed });
    const answer = await service.read('s', { month: '2026-02' });
    expect(answer.orders.counted).toBe(2);
    expect(answer.lines.map((l) => [l.key, l.amount])).toEqual([['grossSales', 50], ['netProfit', 50]]);
    expect(answer.closing).toMatchObject({ version: 1, rulesChanged: false });
    expect(answer.closing!.changes.find((c) => c.key === 'grossSales')).toMatchObject({ closed: 50, now: 0, difference: -50 });
    const now = await service.read('s', { month: '2026-02', figures: 'now' });
    expect([now.closing, now.lines[0]!.amount]).toEqual([null, 0]);
  });

  it('the month before is the closed one only when whole months are compared', async () => {
    const whole = await setup({ '2026-01': closed }).service.read('s', { month: '2026-02' });
    expect([whole.previousClosed, whole.closing, whole.lines[0]!.previous]).toEqual([true, null, 50]);
    const running = await setup({ '2026-02': closed }).service.read('s', { month: '2026-03' });
    expect([running.previousClosed, running.lines[0]!.previous]).toEqual([false, 0]);
  });

  it('other rules: both columns, no change between them', async () => {
    const old = { figures: figures([line('grossSales', 50), net(50)], { versions: { ...rules, salesWithoutTax: false } }) };
    const answer = await setup({ '2026-01': old }).service.read('s', { month: '2026-02' });
    expect(answer.comparison).toBe('RULES_CHANGED');
    expect(answer.lines[0]).toMatchObject({ previous: 50, change: null, changePercent: null });
    expect((await setup({ '2026-02': old }).service.read('s', { month: '2026-02' })).closing!.rulesChanged).toBe(true);
  });

  it('another currency or the flag off: the month as it is now', async () => {
    for (const { service } of [setup({ '2026-02': { ...closed, currencyCode: 'USD' } }), setup({ '2026-02': closed }, false)])
      expect(await service.read('s', { month: '2026-02' })).toMatchObject({ closing: null, orders: { counted: 0 } });
  });

  it('months beside each other take the closed one from the closing, and only work out the others', async () => {
    const { service, period } = setup({ '2026-02': closed });
    const answer = await service.months('s', profitAndLossMonthsQuerySchema.parse({}));
    expect(answer.months.map((m) => [m.month, m.closed, m.orders])).toEqual([['2026-01', false, 0], ['2026-02', true, 2], ['2026-03', false, 0]]);
    expect(answer.lines.find((l) => l.key === 'grossSales')!.cells.map((c) => c.amount)).toEqual([0, 50, 0]);
    expect(period.mock.calls.map((c) => c[1])).not.toContain('2026-02-01');
    expect(answer.rulesDiffer).toBe(false);
  });

  it('the detail of a line says what the line was when the month was closed, also when nothing is left of it', async () => {
    const { service } = setup({ '2026-02': { figures: figures([line('expense:Old', 12, { section: 'EXPENSES', sign: -1 }), net(1)]) } });
    expect(await service.detail('s', 'expense:Old', { month: '2026-02' })).toMatchObject({ rows: [], closed: { amount: 12, state: 'KNOWN' } });
    expect((await service.detail('s', 'expense:Old', { month: '2026-01' }).catch((e: { statusCode: number }) => e))).toMatchObject({ statusCode: 404 });
  });

  it('live() never answers with closed figures', async () => {
    const { service } = setup({ '2026-02': closed });
    expect((await service.live('s', { month: '2026-02' })).figures.orders.counted).toBe(0);
  });
});

it('a report of a closed month says so, with the day in the store’s time zone', () => {
  const closing = { closedAt: '2026-04-02T23:30:00.000Z', changes: [{}] };
  expect(profitAndLossView({ currency: 'EGP', timezone: 'Africa/Cairo', lines: [], closing }).closed).toBe('This month was closed on 2026-04-03. The figures are as they were then. 1 line has changed since. Metrico shows which.');
  expect(profitAndLossView({ currency: 'EGP', lines: [], closing: null }).closed).toBeNull();
});
