import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import type { PixelJourneyService } from '../../../src/modules/pixel/journey/pixel-journey.service.js';
import type { PixelRepository } from '../../../src/modules/pixel/pixel.repository.js';
import { pixelIngestBatchSchema } from '../../../src/modules/pixel/pixel.schema.js';
import { PixelService } from '../../../src/modules/pixel/pixel.service.js';
import type { ShopifyPixelProvisioner } from '../../../src/modules/pixel/pixel.shopify.js';

/**
 * Consent boundary for click-ID capture (AHM-193, AHM-60). A click ID (fbclid, gclid, gbraid, wbraid, ttclid) and the
 * ad identifiers that come with it may be stored only when the shopper consented AND allowed ad sharing AND the store
 * has an ad connection that permits capture. UTMs are ordinary campaign tags and survive without ad sharing.
 */
const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const installationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const now = new Date('2026-09-04T12:00:00.000Z');
const token = 'C'.repeat(43);
const URL_WITH_IDS =
  'https://shop.example/products/shirt?utm_source=meta&utm_medium=paid&utm_campaign=spring&fbclid=FBSECRET&gclid=GSECRET&gbraid=GBSECRET&wbraid=WBSECRET&ttclid=TTSECRET&stride_meta_campaign_id=1001&stride_meta_adset_id=2002&stride_meta_ad_id=3003';
const CLICK_FIELDS = ['metaClickId', 'googleClickId', 'googleBraidedClickId', 'googleWebBraidedClickId', 'tiktokClickId', 'metaCampaignExternalId', 'metaAdSetExternalId', 'metaAdExternalId'] as const;

function build(permitsCapture: boolean) {
  const repository = {
    permitsNativeAdvertisingCapture: vi.fn().mockResolvedValue(permitsCapture),
    findInstallationForIngress: vi.fn().mockResolvedValue({ id: installationId, storeId, status: 'ACTIVE', collectorTokenHash: createHash('sha256').update(token).digest('hex'), pendingCollectorTokenHash: null }),
    insertEvents: vi.fn().mockImplementation(async (_s: string, events: unknown[]) => events.length),
    touchInstallation: vi.fn().mockResolvedValue({ id: installationId }),
    withdrawAdvertisingConsent: vi.fn().mockResolvedValue(undefined),
  } as unknown as PixelRepository;
  const journey = { materializeSessions: vi.fn().mockResolvedValue({ requested: 0, materialized: 0, failed: 0 }) } as unknown as PixelJourneyService;
  return { repository, service: new PixelService(repository, {} as unknown as ShopifyPixelProvisioner, () => now, journey) };
}

const batch = (event: Record<string, unknown>) =>
  pixelIngestBatchSchema.parse({ installationId, collectorToken: token, events: [{ eventId: 'event_consent_001', eventName: 'PAGE_VIEW', eventAt: '2026-09-04T11:59:00.000Z', pageUrl: URL_WITH_IDS, landingPageUrl: URL_WITH_IDS, ...event }] });

async function stored(permitsCapture: boolean, event: Record<string, unknown>) {
  const { repository, service } = build(permitsCapture);
  const result = await service.ingest(batch(event));
  const events = vi.mocked(repository.insertEvents).mock.calls[0]?.[1] ?? [];
  return { result, events: events as Array<Record<string, unknown>> };
}

describe('click-ID consent boundary', () => {
  it.each(['DENIED', 'UNKNOWN'])('stores nothing at all when consent is %s', async (consentState) => {
    const { result, events } = await stored(true, { consentState, adSharingAllowed: true });
    expect(result).toMatchObject({ received: 1, persisted: 0, suppressedForConsent: 1 });
    expect(events).toHaveLength(0);
  });

  it('stores no click ID or ad ID when consent is granted but ad sharing is not allowed, and keeps the UTMs', async () => {
    const { events } = await stored(true, { consentState: 'GRANTED', adSharingAllowed: false });
    expect(events).toHaveLength(1);
    for (const field of CLICK_FIELDS) expect(events[0]![field] ?? null, field).toBeNull();
    expect(events[0]).toMatchObject({ utmSource: 'meta', utmMedium: 'paid', utmCampaign: 'spring' });
    const text = JSON.stringify(events[0]);
    for (const secret of ['FBSECRET', 'GSECRET', 'GBSECRET', 'WBSECRET', 'TTSECRET']) expect(text).not.toContain(secret);
    expect(events[0]!.pageUrl).toBe('https://shop.example/products/shirt');
  });

  it('stores no click ID when the store has no ad connection that permits capture, even if the shopper allowed sharing', async () => {
    const { events } = await stored(false, { consentState: 'GRANTED', adSharingAllowed: true });
    expect(events).toHaveLength(1);
    for (const field of CLICK_FIELDS) expect(events[0]![field] ?? null, field).toBeNull();
    expect(events[0]!.adSharingAllowed).toBe(false);
    expect(JSON.stringify(events[0])).not.toContain('SECRET');
  });

  it('keeps click IDs only when consent, ad sharing and store capture all allow it', async () => {
    const { events } = await stored(true, { consentState: 'GRANTED', adSharingAllowed: true });
    expect(events[0]).toMatchObject({ metaClickId: 'FBSECRET', googleClickId: 'GSECRET', googleBraidedClickId: 'GBSECRET', googleWebBraidedClickId: 'WBSECRET', tiktokClickId: 'TTSECRET', metaAdExternalId: '3003' });
  });

  it('treats NOT_REQUIRED like granted for behaviour, but still needs ad sharing for click IDs', async () => {
    const withoutSharing = await stored(true, { consentState: 'NOT_REQUIRED', adSharingAllowed: false });
    expect(withoutSharing.events).toHaveLength(1);
    expect(withoutSharing.events[0]!.metaClickId ?? null).toBeNull();
    const withSharing = await stored(true, { consentState: 'NOT_REQUIRED', adSharingAllowed: true });
    expect(withSharing.events[0]!.metaClickId).toBe('FBSECRET');
  });
});
