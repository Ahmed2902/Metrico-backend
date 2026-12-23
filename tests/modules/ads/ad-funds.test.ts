import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { adFundsDrafts, evaluateAdFunds, type AdFundsAccountInput } from '../../../src/modules/ads/ad-funds.js';
import { AdFundsService, createAdFundsFindingSource } from '../../../src/modules/ads/ad-funds.service.js';

const now = new Date('2026-12-23T09:00:00Z');
const meta = (over: Partial<AdFundsAccountInput> = {}): AdFundsAccountInput => ({
  id: 'a1', providerEntityId: 'act_1', provider: 'META', name: 'Cairo ads', currency: 'EGP',
  providerData: { spendCapMinor: '1000000', amountSpentMinor: '850000', balanceMinor: '4200' }, lastSyncedAt: new Date('2026-12-23T01:00:00Z'), spendInWindow: 7_000, ...over,
});

describe('days of ad spend left (AHM-298)', () => {
  it('divides what is left under a Meta spending limit by the average day', () => {
    expect(evaluateAdFunds(meta(), 2, now)).toMatchObject({ status: 'LOW', limitedBy: 'SPEND_CAP', remaining: 1_500, spendCap: 10_000, averageDailySpend: 1_000, daysLeft: 1.5 });
    expect(evaluateAdFunds(meta(), 1, now).status).toBe('OK');
  });
  it('does not divide a currency without cents by 100', () => {
    expect(evaluateAdFunds(meta({ currency: 'JPY' }), 2, now)).toMatchObject({ remaining: 150_000, spendCap: 1_000_000 });
  });
  it('reads the TikTok balance as it is', () => {
    expect(evaluateAdFunds(meta({ provider: 'TIKTOK', providerData: { balance: 500 } }), 2, now)).toMatchObject({ status: 'LOW', limitedBy: 'BALANCE', remaining: 500, daysLeft: 0.5 });
  });
  it('says the limit is reached, even with no recent spend', () => {
    expect(evaluateAdFunds(meta({ providerData: { spendCapMinor: '100', amountSpentMinor: '120' }, spendInWindow: 0 }), 2, now)).toMatchObject({ status: 'REACHED', remaining: 0, daysLeft: 0 });
  });
  it('gives no number of days without recent spend', () => {
    expect(evaluateAdFunds(meta({ spendInWindow: 0 }), 2, now)).toMatchObject({ status: 'NO_RECENT_SPEND', remaining: 1_500, daysLeft: null });
  });
  it.each([
    ['no limit on Meta: the bill due is not money left', meta({ providerData: { spendCapMinor: '0', amountSpentMinor: '5', balanceMinor: '900' } })],
    ['nothing reported', meta({ providerData: null })],
    ['used amount missing', meta({ providerData: { spendCapMinor: '100' } })],
    ['a TikTok balance of 0, which an invoiced account also reports', meta({ provider: 'TIKTOK', providerData: { balance: 0 } })],
    ['Google Ads', meta({ provider: 'GOOGLE_ADS' })],
    ['an old sync', meta({ lastSyncedAt: new Date('2026-12-20T01:00:00Z') })],
    ['no currency', meta({ currency: null })],
  ])('is Unknown with a reason, not 0, and raises nothing: %s', (_name, input) => {
    const result = evaluateAdFunds(input, 2, now);
    expect(result).toMatchObject({ status: 'UNKNOWN', remaining: null, daysLeft: null, reason: expect.any(String) });
    expect(adFundsDrafts([result], 2, now)).toEqual([]);
  });
  it('raises one finding per account that is low, and none for a healthy one', () => {
    const drafts = adFundsDrafts([evaluateAdFunds(meta(), 2, now), evaluateAdFunds(meta({ id: 'a2', spendInWindow: 70 }), 2, now)], 2, now);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ ruleId: 'ads_account_funds_low', entityType: 'AD_ACCOUNT', entityId: 'a1', severity: 'MEDIUM', title: 'Cairo ads has about 1.5 days of ad spend left' });
    expect(drafts[0]!.summary).toContain('1,500 EGP is left under the account spending limit');
  });
});

describe('AdFundsService', () => {
  const setup = (goals: object = {}, resolve = vi.fn().mockResolvedValue({ accounts: [{ id: 'a1' }, { id: 'a2' }] })) => {
    const repository = { storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), accountFunds: vi.fn().mockResolvedValue([meta({ id: 'a2', spendInWindow: 70 }), meta()]) };
    return { repository, service: new AdFundsService(repository, { resolve } as never, { read: vi.fn().mockResolvedValue({ sections: { GOALS: { value: goals } } }) } as never, () => now) };
  };
  it('reads the seven full days before today and puts the most urgent account first', async () => {
    const { service, repository } = setup();
    const result = await service.read('s1');
    expect(repository.accountFunds).toHaveBeenCalledWith('s1', ['a1', 'a2'], new Date('2026-12-16T00:00:00Z'), new Date('2026-12-22T00:00:00Z'));
    expect(result).toMatchObject({ state: 'OK', warningDays: 2, warningDaysIsDefault: true });
    expect(result.accounts.map((a) => a.id)).toEqual(['a1', 'a2']);
  });
  it('uses the merchant’s own number of days', async () => {
    const { service } = setup({ adFundsWarningDays: 1 });
    expect((await service.read('s1')).accounts[0]!.status).toBe('OK');
    expect(await createAdFundsFindingSource(service)('s1', now)).toEqual([]);
  });
  it('says when the plan has no channel chosen instead of showing nothing', async () => {
    const { service } = setup({}, vi.fn().mockRejectedValue(new AppError('Choose', 409, 'PLAN_CHANNEL_SELECTION_REQUIRED')));
    expect(await service.read('s1')).toMatchObject({ state: 'BLOCKED', accounts: [] });
  });
});
