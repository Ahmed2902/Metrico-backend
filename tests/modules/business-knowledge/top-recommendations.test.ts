import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/modules/intelligence/index.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  findingsService: { list: vi.fn(), courierMode: vi.fn(), ensureGenerated: vi.fn() },
}));

import { HIDDEN_BRAIN_TEXT } from '../../../src/modules/business-knowledge/brain-visibility.js';
import { AdvisorFeedService } from '../../../src/modules/business-knowledge/advisor-feed.service.js';
import { rankTop, scrubDecisionMoney } from '../../../src/modules/business-knowledge/top-recommendations.js';
import { findingsService, type StoredFinding } from '../../../src/modules/intelligence/index.js';

type Money = { low: number | null; expected?: number | null; high?: number | null; currency: string | null; state: 'KNOWN' | 'PARTIAL' | 'UNKNOWN'; horizonDays?: number };

function finding(id: string, money: Money | null, over: Partial<StoredFinding> = {}): StoredFinding {
  return {
    id, area: 'PRODUCTS', ruleId: 'rule_x', ruleVersion: '1', category: 'INVENTORY_RISK', severity: 'MEDIUM',
    subject: { type: 'PRODUCT', id: 'p', name: 'Shirt' }, title: 't', why: 'w', suggestion: null, explanation: { summary: '', steps: [] },
    decision: money === null ? null : {
      action: 'RESTOCK', target: { type: 'PRODUCT', id: 'p', name: 'Shirt' },
      change: { metric: 'Units', from: 10, to: 40, percent: 3, unit: 'UNITS', currency: null },
      moneyAtStake: { low: money.low, expected: money.expected ?? money.low, high: money.high ?? money.low, currency: money.currency, state: money.state, horizonDays: money.horizonDays ?? 7, basis: 'worked out from 1,200 EGP of sales' },
      because: [], blockedBy: [], reviewAfterDays: 7, alsoConsidered: [],
    },
    impact: { amount: money?.low ?? null, currency: money?.currency ?? null, state: money?.state ?? 'UNKNOWN', score: 0.5 },
    confidence: { level: 'MEDIUM', score: 0.6, limitations: [] }, evidence: [], nextCheck: 'n',
    freshness: { observationStart: '2026-12-01T00:00:00.000Z', observationEnd: '2026-12-07T00:00:00.000Z', comparisonStart: null, comparisonEnd: null, evaluatedAt: '2026-12-08T00:00:00.000Z' },
    courierMode: 'none', firstSeenAt: '2026-12-08T00:00:00.000Z', lastSeenAt: '2026-12-08T00:00:00.000Z', status: 'ACTIVE', clearedAt: null, userStatus: 'NEW', dismissReason: null, statusNote: null, snoozedUntil: null, statusChangedAt: null, statusChangedByUserId: null,
    ...over,
  } as StoredFinding;
}
const known = (low: number, currency = 'EGP'): Money => ({ low, currency, state: 'KNOWN' });

describe('rankTop', () => {
  it('ranks by the conservative end, mixing KNOWN, PARTIAL and UNKNOWN, with unpriced last', () => {
    const list = [
      finding('fnd_unknown', { low: null, currency: null, state: 'UNKNOWN' }, { severity: 'CRITICAL' }),
      finding('fnd_small', known(100)),
      finding('fnd_partial', { low: 500, currency: 'EGP', state: 'PARTIAL' }),
      finding('fnd_big', known(900)),
      finding('fnd_none', null),
    ];
    const top = rankTop(list, 'EGP', 5, true);
    expect(top.map((t) => t.finding.id)).toEqual(['fnd_big', 'fnd_partial', 'fnd_small', 'fnd_unknown']);
    expect(top.map((t) => t.pricing)).toEqual(['PRICED', 'PRICED', 'PRICED', 'UNPRICED']);
    expect(top[0]!.rankReason).toBe('Ranked first: at least 900 EGP a week at stake, medium confidence.');
    expect(top[1]!.rankReason).toContain('based on partial data');
    expect(top[3]!.rankReason).toContain("can't price this yet");
  });

  it('orders by low, not by expected or high', () => {
    const top = rankTop([finding('fnd_a', { low: 100, expected: 5000, high: 9000, currency: 'EGP', state: 'KNOWN' }), finding('fnd_b', known(300))], 'EGP', 5, true);
    expect(top.map((t) => t.finding.id)).toEqual(['fnd_b', 'fnd_a']);
  });

  it('never compares two currencies: the store currency first, then each other currency on its own', () => {
    const top = rankTop([finding('fnd_usd_big', known(99_999, 'USD')), finding('fnd_egp', known(10)), finding('fnd_usd_small', known(5, 'USD')), finding('fnd_eur', known(7, 'EUR'))], 'EGP', 5, true);
    expect(top.map((t) => t.finding.id)).toEqual(['fnd_egp', 'fnd_eur', 'fnd_usd_big', 'fnd_usd_small']);
  });

  it('breaks ties on confidence, then severity, then id, and respects the limit', () => {
    const a = finding('fnd_b', known(100), { confidence: { level: 'LOW', score: 0.3, limitations: [] } });
    const b = finding('fnd_c', known(100), { confidence: { level: 'HIGH', score: 0.9, limitations: [] } });
    const c = finding('fnd_a', known(100), { confidence: { level: 'HIGH', score: 0.9, limitations: [] }, severity: 'HIGH' });
    expect(rankTop([a, b, c], 'EGP', 2, true).map((t) => t.finding.id)).toEqual(['fnd_a', 'fnd_c']);
  });

  it('leaves amounts out of the reason when the reader may not see money', () => {
    const [first] = rankTop([finding('fnd_a', known(900))], 'EGP', 5, false);
    expect(first!.rankReason).not.toMatch(/\d/);
  });
});

describe('scrubDecisionMoney', () => {
  it('keeps the action and target and removes every amount', () => {
    const out = scrubDecisionMoney(finding('fnd_a', known(900)));
    expect(out.decision).toMatchObject({ action: 'RESTOCK', target: { name: 'Shirt' } });
    expect(out.decision!.moneyAtStake).toMatchObject({ low: null, expected: null, high: null, currency: null, state: 'UNKNOWN', basis: '' });
    expect(out.decision!.change).toMatchObject({ from: null, to: null });
    expect(out.impact).toMatchObject({ amount: null, currency: null });
  });
});

describe('AdvisorFeedService.top', () => {
  const brain = {
    read: async () => ({
      currencyCode: 'EGP', timeZone: 'Africa/Cairo',
      sections: { GOALS: { value: { targetMarginPercent: null, targetCostPerOrder: null, targetRoas: null, monthlyRevenueTarget: null } }, PRODUCT_FACTS: { value: { items: [] } }, RULES: { value: { items: [] } }, SEASONALITY: { value: { items: [] } } },
    }),
  } as never;
  const trackRecord = { done: 4, waiting: 1, worked: 2, didNotWork: 1, unclear: 0 };
  const outcomes = { forKeys: vi.fn(async () => new Map()), trackRecord: async () => trackRecord };
  const service = () => new AdvisorFeedService(brain, () => new Date('2026-12-09T09:00:00Z'), undefined, undefined, outcomes as never);

  function stub(findings: StoredFinding[]) {
    vi.mocked(findingsService.list).mockResolvedValue(findings as never);
    vi.mocked(findingsService.courierMode).mockResolvedValue('none' as never);
    vi.mocked(findingsService.ensureGenerated).mockResolvedValue({ status: 'OK', lastSucceededAt: null } as never);
  }

  it('returns only open findings with a decision, ranked, and limited', async () => {
    stub([
      finding('fnd_a', known(100)),
      finding('fnd_b', known(300)),
      finding('fnd_dismissed', known(9000), { userStatus: 'DISMISSED' }),
      finding('fnd_nodecision', null),
    ]);
    const result = await service().top('store', { limit: 1 });
    expect(result.items.map((i) => [i.rank, i.finding.id])).toEqual([[1, 'fnd_b']]);
    expect(result.totalWithDecision).toBe(2);
  });

  it('keeps the merchant\u2019s rule texts from a Viewer in the feed, and shows them to others', async () => {
    stub([]);
    const read = await (brain as { read: () => Promise<{ sections: object }> }).read();
    const withRules = { read: async () => ({ ...read, sections: { ...read.sections, RULES: { value: { items: [{ id: 'r1', text: 'Never spend above 5000 a day' }] } } } }) } as never;
    const feed = new AdvisorFeedService(withRules, () => new Date('2026-12-09T09:00:00Z'), { courierPromptDismissed: async () => true } as never, undefined, outcomes as never);
    const query = { status: 'OPEN', page: 1, pageSize: 10 } as never;
    expect((await feed.feed('store', query, false)).context.rules).toEqual([{ id: 'r1', text: HIDDEN_BRAIN_TEXT }]);
    expect((await feed.feed('store', query, true)).context.rules).toEqual([{ id: 'r1', text: 'Never spend above 5000 a day' }]);
  });

  it('adds up every listed finding, not only those of the page, and gives a Viewer no total', async () => {
    stub([finding('fnd_a', known(100)), finding('fnd_b', known(300)), finding('fnd_c', null)]);
    const read = new AdvisorFeedService(brain, () => new Date('2026-12-09T09:00:00Z'), { courierPromptDismissed: async () => true } as never, undefined, outcomes as never);
    const query = { status: 'OPEN', page: 1, pageSize: 1 } as never;
    const feed = await read.feed('store', query, true);
    expect(feed.items).toHaveLength(1);
    expect(feed.impactSummary!.counted + feed.impactSummary!.notCounted.reduce((sum, r) => sum + r.count, 0)).toBe(3);
    expect(feed.trackRecord).toEqual(trackRecord);
    const viewer = await read.feed('store', query, false);
    expect(viewer.impactSummary).toBeNull();
    expect((viewer.items[0] as { impact: object }).impact).toMatchObject({ amount: null, low: null, high: null, basis: null, kind: null, period: null });
  });

  it('gives a Viewer no money findings and no amounts on the rest', async () => {
    stub([finding('fnd_money', known(900), { area: 'MONEY' }), finding('fnd_stock', known(400))]);
    const result = await service().top('store', { limit: 5 }, false);
    expect(result.items.map((i) => i.finding.id)).toEqual(['fnd_stock']);
    const json = JSON.stringify(result.items);
    expect(json).not.toContain('400');
    expect(json).not.toContain('1,200');
  });

  const outcomeView = (action: 'CUT' | 'RESTOCK') => ({
    verdict: 'WORKED', action, summary: 'Spend fell 40% and profit rose by 310 EGP.', doneOn: '2026-12-01', reviewOn: '2026-12-09', measuredAt: '2026-12-09T03:00:00.000Z',
    before: { window: { from: '2026-11-24', to: '2026-11-30' }, values: { spend: 500 }, currency: 'EGP' }, after: { window: { from: '2026-12-02', to: '2026-12-08' }, values: { spend: 300 }, currency: 'EGP' },
  });

  it('attaches the outcome of a decision marked done earlier (AHM-254)', async () => {
    stub([finding('fnd_a', known(100))]);
    outcomes.forKeys.mockResolvedValueOnce(new Map([['fnd_a', outcomeView('RESTOCK')]]) as never);
    const result = await service().top('store', { limit: 5 });
    expect(result.items[0]!.finding.outcome).toMatchObject({ verdict: 'WORKED', action: 'RESTOCK' });
  });

  it('keeps ad outcomes, which carry spend and profit, away from a Viewer, and units-only restock outcomes visible', async () => {
    stub([finding('fnd_cut', known(100)), finding('fnd_restock', known(90))]);
    outcomes.forKeys.mockResolvedValueOnce(new Map([['fnd_cut', outcomeView('CUT')], ['fnd_restock', outcomeView('RESTOCK')]]) as never);
    const result = await service().top('store', { limit: 5 }, false);
    expect(Object.fromEntries(result.items.map((i) => [i.finding.id, i.finding.outcome?.action ?? null]))).toEqual({ fnd_cut: null, fnd_restock: 'RESTOCK' });
  });
});
