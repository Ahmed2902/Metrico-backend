import { describe, expect, it } from 'vitest';

import { evaluateGuardrails, NO_LIMITS, type GuardrailInput } from '../../../src/modules/business-performance/guardrails.js';

const none = NO_LIMITS;
const input = (o: Partial<GuardrailInput> = {}): GuardrailInput => ({
  limits: none,
  days: [{ date: '2026-12-13', adSpend: 800 }, { date: '2026-12-14', adSpend: 1_200 }, { date: '2026-12-15', adSpend: 1_500 }],
  contribution: { amount: 900, netRevenue: 10_000 },
  courierConnected: true,
  refusalRate: { value: 0.18, of: 100 },
  ...o,
});
const by = (r: ReturnType<typeof evaluateGuardrails>, key: string) => r.items.find((g) => g.key === key)!;

describe('guardrails (AHM-292)', () => {
  it('an unset guardrail does nothing', () => {
    const r = evaluateGuardrails(input());
    expect(r.anySet).toBe(false);
    expect(r.items.every((g) => g.state === 'NOT_SET')).toBe(true);
    expect(r.crossed).toEqual([]);
  });

  it('daily spend fires with the excess as money at stake, and does not fire under the limit', () => {
    const fires = by(evaluateGuardrails(input({ limits: { ...none, maxDailyAdSpend: 1_000 } })), 'MAX_DAILY_AD_SPEND');
    expect(fires).toMatchObject({ state: 'CROSSED', actual: 1_500, limit: 1_000, daysOver: 2, amountAtStake: 700 });
    expect(by(evaluateGuardrails(input({ limits: { ...none, maxDailyAdSpend: 2_000 } })), 'MAX_DAILY_AD_SPEND')).toMatchObject({ state: 'OK', amountAtStake: null });
  });

  it('daily spend is Unknown, not fine, when no day is known', () => {
    const r = by(evaluateGuardrails(input({ limits: { ...none, maxDailyAdSpend: 1_000 }, days: [{ date: '2026-12-15', adSpend: null }] })), 'MAX_DAILY_AD_SPEND');
    expect(r.state).toBe('UNKNOWN');
  });

  it('margin fires below the minimum with the shortfall, and not at or above it', () => {
    const fires = by(evaluateGuardrails(input({ limits: { ...none, minContributionMarginPercent: 15 } })), 'MIN_CONTRIBUTION_MARGIN');
    expect(fires).toMatchObject({ state: 'CROSSED', actual: 9, amountAtStake: 600 });
    expect(by(evaluateGuardrails(input({ limits: { ...none, minContributionMarginPercent: 9 } })), 'MIN_CONTRIBUTION_MARGIN').state).toBe('OK');
    expect(by(evaluateGuardrails(input({ limits: { ...none, minContributionMarginPercent: 15 }, contribution: { amount: null, netRevenue: 10_000 } })), 'MIN_CONTRIBUTION_MARGIN').state).toBe('UNKNOWN');
  });

  it('refusal rate fires above the limit, needs a courier, and is Unknown with no final orders', () => {
    const limits = { ...none, maxRefusalRatePercent: 15 };
    expect(by(evaluateGuardrails(input({ limits })), 'MAX_REFUSAL_RATE')).toMatchObject({ state: 'CROSSED', actual: 18 });
    expect(by(evaluateGuardrails(input({ limits: { ...none, maxRefusalRatePercent: 20 } })), 'MAX_REFUSAL_RATE').state).toBe('OK');
    const noCourier = by(evaluateGuardrails(input({ limits, courierConnected: false })), 'MAX_REFUSAL_RATE');
    expect(noCourier).toMatchObject({ state: 'NEEDS_COURIER', message: 'Connect a courier to use this limit.' });
    expect(by(evaluateGuardrails(input({ limits, refusalRate: { value: null, of: 0 } })), 'MAX_REFUSAL_RATE').state).toBe('UNKNOWN');
  });

  it('a channel limit reads only its own channel, and is Unknown when that channel has no known day', () => {
    const days = [{ date: '2026-12-14', adSpend: 900, byChannel: { META: 600, TIKTOK: 300 } }, { date: '2026-12-15', adSpend: 700, byChannel: { META: 400, TIKTOK: 300 } }];
    const limits = { ...none, maxDailyAdSpendMeta: 500, maxDailyAdSpendTiktok: 500, maxDailyAdSpendGoogle: 500 };
    const r = evaluateGuardrails(input({ limits, days }));
    expect(by(r, 'MAX_DAILY_AD_SPEND_META')).toMatchObject({ state: 'CROSSED', actual: 600, daysOver: 1, amountAtStake: 100 });
    expect(by(r, 'MAX_DAILY_AD_SPEND_TIKTOK')).toMatchObject({ state: 'OK', actual: 300 });
    expect(by(r, 'MAX_DAILY_AD_SPEND_GOOGLE').state).toBe('UNKNOWN');
    expect(by(r, 'MAX_DAILY_AD_SPEND').state).toBe('NOT_SET');
  });

  it('campaign share fires above the limit with the spend over it, not at it, and is Unknown without campaign spend', () => {
    const topCampaign = { name: 'Eid', spend: 6_000, totalSpend: 10_000 };
    const at = (share: number, top: typeof topCampaign | null = topCampaign) => by(evaluateGuardrails(input({ limits: { ...none, maxCampaignSpendSharePercent: share }, topCampaign: top })), 'MAX_CAMPAIGN_SPEND_SHARE');
    expect(at(50)).toMatchObject({ state: 'CROSSED', actual: 60, amountAtStake: 1_000 });
    expect(at(60).state).toBe('OK');
    expect(at(50, null).state).toBe('UNKNOWN');
  });

  it('cash position is money in less fixed costs, needs a courier, and is Unknown when a part is missing', () => {
    const cash = { received: 50_000, fixedCosts: 20_000 };
    const at = (min: number, over: Partial<GuardrailInput> = {}) => by(evaluateGuardrails(input({ limits: { ...none, minCashPosition: min }, cash, ...over })), 'MIN_CASH_POSITION');
    expect(at(40_000)).toMatchObject({ state: 'CROSSED', actual: 30_000, amountAtStake: 10_000 });
    expect(at(30_000).state).toBe('OK');
    expect(at(40_000, { courierConnected: false })).toMatchObject({ state: 'NEEDS_COURIER', message: 'Connect a courier to use this limit.' });
    expect(at(40_000, { cash: { received: null, fixedCosts: 20_000 } }).state).toBe('UNKNOWN');
    expect(at(40_000, { cash: { received: 50_000, fixedCosts: null } }).state).toBe('UNKNOWN');
  });

  it('lists crossed guardrails first', () => {
    const r = evaluateGuardrails(input({ limits: { ...none, maxDailyAdSpend: 5_000, minContributionMarginPercent: 15, maxRefusalRatePercent: 20 } }));
    expect(r.items[0]!.state).toBe('CROSSED');
    expect(r.crossed.map((g) => g.key)).toEqual(['MIN_CONTRIBUTION_MARGIN']);
  });
});
