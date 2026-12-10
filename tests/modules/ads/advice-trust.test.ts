import { describe, expect, it, vi } from 'vitest';

import { buildDefaultFindingRegistry } from '../../../src/modules/intelligence/findings/default-registry.js';
import { isMoneyFinding } from '../../../src/modules/stores/index.js';
import { AdviceTrustService, adviceTrustFrom, applyAdviceTrust, trackingUntrustedDraft, type DeliveryTrustInput, type TrustInput } from '../../../src/modules/ads/advice-trust.js';
import type { RecommendationDraft } from '../../../src/modules/intelligence/index.js';

const delivery = (over: Partial<DeliveryTrustInput> = {}): DeliveryTrustInput => ({ state: 'LIVE', shopifyOrders: 100, accepted: 96, waiting: 0, failed: 2, excluded: 0, notQueued: 2, finished: 98, failureRate: 0.02, late: 2, ...over });
const input = (over: Partial<TrustInput> = {}): TrustInput => ({
  provider: 'META', label: 'Meta', delivery: delivery(),
  pixel: { status: 'ACTIVE', ageHours: 1, rollupFailed: false },
  connection: { status: 'ACTIVE', freshness: 'FRESH' },
  ...over,
});

describe('adviceTrustFrom', () => {
  it('trusts a platform whose events arrive, whose pixel is live and whose account is syncing', () => {
    const trust = adviceTrustFrom(input());
    expect(trust).toMatchObject({ level: 'TRUSTED', deliveryKnown: true, seenShare: 0.96, reasons: [] });
  });

  it('does not trust a platform that saw 41% of the orders, and says so in numbers', () => {
    const trust = adviceTrustFrom(input({ delivery: delivery({ accepted: 41, notQueued: 59, failed: 0 }) }));
    expect(trust.level).toBe('UNTRUSTED');
    expect(trust.seenShare).toBe(0.41);
    expect(trust.reasons[0]).toMatchObject({ code: 'DELIVERY_GAP', level: 'UNTRUSTED', message: 'Meta saw 41% of your orders. Fix event delivery before changing budgets.' });
  });

  it('does not trust a platform that acknowledged none of the orders', () => {
    const trust = adviceTrustFrom(input({ delivery: delivery({ shopifyOrders: 8, accepted: 0, failed: 8, notQueued: 0, finished: 8, failureRate: 1 }) }));
    expect(trust.level).toBe('UNTRUSTED');
    expect(trust.reasons[0]!.code).toBe('DELIVERY_NO_PURCHASES');
  });

  it('does not count orders waiting in the queue as missing, nor orders Metrico chose not to send', () => {
    expect(adviceTrustFrom(input({ delivery: delivery({ accepted: 70, waiting: 25, notQueued: 5, failed: 0 }) })).level).toBe('TRUSTED');
    // 100 orders, 40 deliberately not sent (permission), 55 of the 60 meant to be sent were acknowledged: 92%, not 55%.
    const excluded = adviceTrustFrom(input({ delivery: delivery({ shopifyOrders: 100, excluded: 40, accepted: 55, waiting: 0, failed: 5, notQueued: 0 }) }));
    expect(excluded).toMatchObject({ ordersCompared: 60, seenShare: 0.917, level: 'TRUSTED' });
    expect(adviceTrustFrom(input({ delivery: delivery({ shopifyOrders: 100, excluded: 0, accepted: 55, waiting: 0, failed: 5, notQueued: 40 }) })).level).toBe('DEGRADED');
  });

  it('keeps the decision but lowers confidence when 60% to 80% of orders arrive, or many events fail, or many are late', () => {
    expect(adviceTrustFrom(input({ delivery: delivery({ accepted: 70, notQueued: 30, failed: 0 }) })).level).toBe('DEGRADED');
    expect(adviceTrustFrom(input({ delivery: delivery({ finished: 100, failureRate: 0.12 }) })).reasons.map((r) => r.code)).toContain('DELIVERY_FAILURES');
    expect(adviceTrustFrom(input({ delivery: delivery({ late: 30 }) })).reasons.map((r) => r.code)).toContain('DELIVERY_LATE');
  });

  it('has no delivery verdict, and says so, when the platform is not sending live or has too few orders', () => {
    const shadow = adviceTrustFrom(input({ delivery: delivery({ state: 'SHADOW', accepted: 0 }) }));
    expect(shadow).toMatchObject({ level: 'TRUSTED', deliveryKnown: false, seenShare: null });
    const few = adviceTrustFrom(input({ delivery: delivery({ shopifyOrders: 12, accepted: 6, notQueued: 6, failed: 0 }) }));
    expect(few).toMatchObject({ level: 'TRUSTED', deliveryKnown: false });
    expect(adviceTrustFrom(input({ delivery: null })).deliveryKnown).toBe(false);
  });

  it('still reads the other checks when delivery is unknown', () => {
    const trust = adviceTrustFrom(input({ delivery: null, pixel: { status: 'ERROR', ageHours: null, rollupFailed: false } }));
    expect(trust.level).toBe('UNTRUSTED');
    expect(trust.deliveryKnown).toBe(false);
  });

  it('does not trust any platform when the Metrico pixel is not working', () => {
    for (const status of ['ERROR', 'DISABLED', 'NOT_INSTALLED']) expect(adviceTrustFrom(input({ pixel: { status, ageHours: null, rollupFailed: false } })).reasons[0]).toMatchObject({ code: 'PIXEL_UNAVAILABLE', level: 'UNTRUSTED' });
    expect(adviceTrustFrom(input({ pixel: { status: 'ACTIVE', ageHours: 1, rollupFailed: true } })).level).toBe('UNTRUSTED');
  });

  it('lowers confidence while the pixel is being set up or has been quiet for two days', () => {
    expect(adviceTrustFrom(input({ pixel: { status: 'PROVISIONING', ageHours: null, rollupFailed: false } })).level).toBe('DEGRADED');
    expect(adviceTrustFrom(input({ pixel: { status: 'ACTIVE', ageHours: 60, rollupFailed: false } })).reasons[0]).toMatchObject({ code: 'PIXEL_STALE', level: 'DEGRADED' });
    expect(adviceTrustFrom(input({ pixel: { status: 'ACTIVE', ageHours: 40, rollupFailed: false } })).level).toBe('TRUSTED');
  });

  it('does not trust a platform whose ad account needs reconnecting, and only lowers confidence for a late sync', () => {
    expect(adviceTrustFrom(input({ connection: { status: 'REAUTH_REQUIRED', freshness: 'STALE' } })).reasons[0]).toMatchObject({ code: 'AD_ACCOUNT_REAUTH_REQUIRED', level: 'UNTRUSTED' });
    expect(adviceTrustFrom(input({ connection: { status: 'ACTIVE', freshness: 'STALE' } })).level).toBe('DEGRADED');
  });

  it('collects every reason, and the worst one decides the level', () => {
    const trust = adviceTrustFrom(input({ delivery: delivery({ late: 30 }), connection: { status: 'REAUTH_REQUIRED', freshness: 'STALE' } }));
    expect(trust.level).toBe('UNTRUSTED');
    expect(trust.reasons.map((r) => r.code).sort()).toEqual(['AD_ACCOUNT_REAUTH_REQUIRED', 'DELIVERY_LATE']);
  });
});

describe('applyAdviceTrust', () => {
  const draft = { confidenceScore: 0.8, evidenceQuality: 'HIGH', limitations: [] } as unknown as RecommendationDraft;
  it('lowers confidence and evidence quality and adds a limitation, only for degraded tracking', () => {
    const degraded = applyAdviceTrust(draft, adviceTrustFrom(input({ delivery: delivery({ late: 30 }) })));
    expect(degraded.confidenceScore).toBe(0.6);
    expect(degraded.evidenceQuality).toBe('MEDIUM');
    expect(degraded.limitations[0]).toMatchObject({ code: 'TRACKING_DEGRADED' });
    expect(applyAdviceTrust(draft, adviceTrustFrom(input()))).toBe(draft);
    expect(applyAdviceTrust(draft, undefined)).toBe(draft);
  });
});

describe('AdviceTrustService', () => {
  const read = (state = 'LIVE') => ({
    providers: [{ provider: 'META', state, purchaseGap: { shopifyOrders: 100, accepted: 41, waiting: 0, failed: 0, excluded: 0, notQueued: 59 }, purchases: { finished: 41, failureRate: 0, late: 0 } }],
  });
  const pixel = { installation: { status: 'ACTIVE', lastEventAt: new Date('2026-12-09T08:00:00Z') }, attributionRollup: { lastError: null } };
  const now = () => new Date('2026-12-09T09:00:00Z');

  it('reads delivery, the pixel and the ad account together', async () => {
    const delivery = { read: vi.fn(async () => read()) };
    const service = new AdviceTrustService(delivery as never, { read: async () => pixel } as never, async () => [{ provider: 'META', status: 'ACTIVE', lastSyncedAt: new Date('2026-12-09T05:00:00Z') }], now);
    const trust = (await service.forStore('s1')).get('META')!;
    expect(delivery.read).toHaveBeenCalledWith('s1', { days: 7 });
    expect(trust).toMatchObject({ level: 'UNTRUSTED', seenShare: 0.41, ordersCompared: 100, acceptedOrders: 41 });
    expect((await service.forProvider('s1', 'META'))?.level).toBe('UNTRUSTED');
  });

  it('marks a connection with an old last sync as stale', async () => {
    const service = new AdviceTrustService({ read: async () => read('SHADOW') } as never, { read: async () => pixel } as never, async () => [{ provider: 'META', status: 'ACTIVE', lastSyncedAt: new Date('2026-12-07T00:00:00Z') }], now);
    expect((await service.forStore('s1')).get('META')).toMatchObject({ level: 'DEGRADED', reasons: [{ code: 'AD_ACCOUNT_SYNC_STALE' }] });
  });

  it('refuses to guess when no delivery reader was handed over', async () => {
    await expect(new AdviceTrustService(null, { read: async () => pixel } as never, async () => [], now).forStore('s1')).rejects.toThrow('not wired');
  });
});

describe('trackingUntrustedDraft', () => {
  const window = { currentStart: new Date('2026-12-02T00:00:00Z'), currentEnd: new Date('2026-12-08T23:59:59Z'), previousStart: new Date('2026-11-25T00:00:00Z'), previousEnd: new Date('2026-12-01T23:59:59Z') };
  const context = { storeId: '11111111-1111-4111-8111-111111111111', now: new Date('2026-12-09T03:00:00Z'), courierMode: 'none' as const };

  it('becomes a registered FIX_TRACKING finding that names the gap, with no amounts and an Unknown value', () => {
    const trust = adviceTrustFrom(input({ delivery: delivery({ accepted: 41, notQueued: 59, failed: 0 }) }));
    const finding = buildDefaultFindingRegistry().toFinding(trackingUntrustedDraft(trust, { heldDecisions: 2, window }), context)!;
    expect(finding).toMatchObject({ ruleId: 'ads_tracking_untrusted', area: 'DATA_QUALITY', title: 'Fix tracking for Meta before changing its budgets' });
    expect(finding.decision).toMatchObject({ action: 'FIX_TRACKING', target: { type: 'AD_ACCOUNT', id: 'META', name: 'Meta' }, moneyAtStake: { state: 'UNKNOWN', low: null } });
    expect(finding.evidence.find((e) => e.key === 'gapRate')?.value).toBe(0.59);
    expect(finding.evidence.find((e) => e.key === 'heldDecisions')?.value).toBe(2);
    // A Viewer may read it: it says nothing about money.
    expect(isMoneyFinding(finding)).toBe(false);
    expect(`${finding.title} ${finding.why} ${finding.suggestion}`).not.toMatch(/EGP|USD/);
  });

  it('names the action by cause: reconnect the account, repair the pixel, or fix delivery', () => {
    const text = (over: Partial<TrustInput>) => trackingUntrustedDraft(adviceTrustFrom(input(over)), { heldDecisions: 0, window }).suggestedAction;
    expect(text({ connection: { status: 'REAUTH_REQUIRED', freshness: 'STALE' } })).toContain('Reconnect Meta in Integrations');
    expect(text({ pixel: { status: 'ERROR', ageHours: null, rollupFailed: false } })).toContain('Metrico pixel is installed and active');
    expect(text({ delivery: delivery({ accepted: 41, notQueued: 59, failed: 0 }) })).toContain('send a test purchase');
  });
});
