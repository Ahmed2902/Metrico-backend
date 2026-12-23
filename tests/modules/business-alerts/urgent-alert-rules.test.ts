import { describe, expect, it } from 'vitest';

import { evaluateUrgentAlerts, isQuietHour, urgentFindingDrafts, type UrgentAlertInput } from '../../../src/modules/business-alerts/urgent-alert-rules.js';
import { buildUrgentAlertEmail } from '../../../src/modules/business-alerts/urgent-alerts.email.js';
import { buildDefaultFindingRegistry } from '../../../src/modules/intelligence/findings/default-registry.js';

const quiet: UrgentAlertInput = { day: '2026-12-23', week: '2026-W52', spendToday: null, funds: null, refusals: null, guardrails: null };
const campaign = (spend: number, breakEvenCpa = 100) => ({ id: 'c1', providerEntityId: 'p1', name: 'Winter', provider: 'META' as const, spend, breakEvenCpa });
const spend = (totalSpend: number | null, ...withoutOrders: ReturnType<typeof campaign>[]) => ({ date: '2026-12-23', currency: 'EGP', totalSpend, withoutOrders });
const refusals = (today: number | null, dailyAverage: number | null, courierConnected = true) => ({ courierConnected, today, dailyAverage, averageOverDays: 30 });
const guardrail = (key: string, state: string, limit: number | null) => ({ key, state, limit, actual: 12, title: 't', amountAtStake: null, message: 'Contribution is 12%.' }) as never;
const fund = (over: object) => ({ id: 'a', name: 'Cairo ads', status: 'LOW', daysLeft: 0.5, remaining: 50, averageDailySpend: 100, currency: 'EGP', ...over }) as never;
const types = (over: Partial<UrgentAlertInput>) => evaluateUrgentAlerts({ ...quiet, ...over }).map((a) => a.type);

describe('urgent alert rules', () => {
  it('says nothing when nothing is known', () => {
    expect(evaluateUrgentAlerts(quiet)).toEqual([]);
    expect(urgentFindingDrafts(quiet, new Date())).toEqual([]);
    expect(types({ spendToday: spend(null), funds: [fund({ status: 'UNKNOWN', daysLeft: null })], refusals: refusals(null, null) })).toEqual([]);
  });

  it('needs more than twice the break-even cost per order', () => {
    expect(types({ spendToday: spend(200, campaign(200)) })).toEqual([]);
    expect(types({ spendToday: spend(201, campaign(201)) })).toEqual(['SPEND_NO_ORDERS']);
  });

  it('warns under one day of funds, or when the limit is used up', () => {
    expect(types({ funds: [fund({ daysLeft: 1 })] })).toEqual([]);
    expect(types({ funds: [fund({})] })).toEqual(['AD_FUNDS']);
    expect(types({ funds: [fund({ status: 'REACHED', daysLeft: 0, remaining: 0 })] })).toEqual(['AD_FUNDS']);
  });

  it('needs a courier, a usual day to compare with, and more than one or two refusals', () => {
    expect(types({ refusals: refusals(9, 2, false) })).toEqual([]);
    expect(types({ refusals: refusals(9, null) })).toEqual([]);
    expect(types({ refusals: refusals(2, 0.1) })).toEqual([]);
    expect(types({ refusals: refusals(4, 2) })).toEqual([]);
    expect(types({ refusals: refusals(5, 2) })).toEqual(['REFUSALS']);
  });

  it('checks the daily limit on today’s spend and repeats slow limits once a week', () => {
    const alerts = evaluateUrgentAlerts({ ...quiet, spendToday: spend(600), guardrails: [guardrail('MAX_DAILY_AD_SPEND', 'OK', 500), guardrail('MIN_CONTRIBUTION_MARGIN', 'CROSSED', 20)] });
    expect(alerts.map((a) => a.dedupeKey)).toEqual(['GUARDRAIL|MAX_DAILY_AD_SPEND|2026-12-23', 'GUARDRAIL|MIN_CONTRIBUTION_MARGIN|2026-W52']);
    // Crossed on an earlier day only: today is within the limit, so it is not urgent.
    expect(types({ spendToday: spend(400), guardrails: [guardrail('MAX_DAILY_AD_SPEND', 'CROSSED', 500)] })).toEqual([]);
  });

  it('gives every alert a registered Advisor finding', () => {
    const drafts = urgentFindingDrafts({ ...quiet, spendToday: spend(600, campaign(300)), refusals: refusals(9, 2), guardrails: [guardrail('MAX_DAILY_AD_SPEND', 'OK', 500), guardrail('MIN_CONTRIBUTION_MARGIN', 'CROSSED', 20), guardrail('MAX_REFUSAL_RATE', 'CROSSED', 10)] }, new Date('2026-12-23T12:00:00Z'));
    expect(drafts.map((d) => d.ruleId)).toEqual(['ads_spend_today_no_orders', 'delivery_refusals_spike', 'guardrail_daily_spend_crossed', 'guardrail_margin_crossed', 'guardrail_refusal_rate_crossed']);
    const registry = buildDefaultFindingRegistry();
    for (const d of drafts) expect(registry.describe(d.ruleId), d.ruleId).toBeTruthy();
  });

  it('knows quiet hours across midnight, within a day, and none', () => {
    expect([22, 23, 0, 7, 8].map((h) => isQuietHour(h, 23, 8))).toEqual([false, true, true, true, false]);
    expect([12, 13, 14, 15].map((h) => isQuietHour(h, 13, 15))).toEqual([false, true, true, false]);
    expect(isQuietHour(3, 5, 5)).toBe(false);
  });

  it('escapes merchant text and links to the app', () => {
    const mail = buildUrgentAlertEmail({ storeName: 'A&B', openUrl: 'https://app.example/x', alerts: [{ dedupeKey: 'k', headline: '<b>Winter</b> is spending', detail: 'd', screen: 'Ads' }] });
    expect(mail.html).toContain('&lt;b&gt;Winter');
    expect(mail.html).not.toContain('<b>Winter');
    expect(mail.text).toContain('https://app.example/x');
  });

  it('every limit has its own text and finding, and an unset or met one raises nothing (AHM-292)', () => {
    const keys = { MAX_DAILY_AD_SPEND_META: 'guardrail_meta_spend_crossed', MAX_DAILY_AD_SPEND_TIKTOK: 'guardrail_tiktok_spend_crossed', MAX_DAILY_AD_SPEND_GOOGLE: 'guardrail_google_spend_crossed', MAX_CAMPAIGN_SPEND_SHARE: 'guardrail_campaign_share_crossed', MIN_CASH_POSITION: 'guardrail_cash_crossed' };
    for (const [key, ruleId] of Object.entries(keys)) {
      expect(urgentFindingDrafts({ ...quiet, guardrails: [guardrail(key, 'CROSSED', 20)] }, new Date('2026-12-23T10:00:00Z')).map((d) => d.ruleId)).toEqual([ruleId]);
      expect(evaluateUrgentAlerts({ ...quiet, guardrails: [guardrail(key, 'CROSSED', 20)] })[0]!.dedupeKey).toBe(`GUARDRAIL|${key}|2026-W52`);
      for (const state of ['OK', 'NOT_SET', 'UNKNOWN', 'NEEDS_COURIER']) expect(evaluateUrgentAlerts({ ...quiet, guardrails: [guardrail(key, state, 20)] })).toEqual([]);
    }
  });
});
