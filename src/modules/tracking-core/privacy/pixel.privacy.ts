import {
  PIXEL_DEFAULT_RETENTION_DAYS,
  PIXEL_MAX_RETENTION_DAYS,
  type StorefrontAttributionInput,
  type StorefrontConsentState,
} from './pixel.types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

type AttributionKey = keyof StorefrontAttributionInput;

const ATTRIBUTION_QUERY_KEYS: ReadonlyArray<[string, AttributionKey]> = [
  ['utm_source', 'utmSource'],
  ['utm_medium', 'utmMedium'],
  ['utm_campaign', 'utmCampaign'],
  ['utm_content', 'utmContent'],
  ['utm_term', 'utmTerm'],
  ['fbclid', 'metaClickId'],
  ['gclid', 'googleClickId'],
  ['gbraid', 'googleBraidedClickId'],
  ['wbraid', 'googleWebBraidedClickId'],
  ['ttclid', 'tiktokClickId'],
  ['stride_meta_campaign_id', 'metaCampaignExternalId'],
  ['stride_meta_adset_id', 'metaAdSetExternalId'],
  ['stride_meta_ad_id', 'metaAdExternalId'],
  ['metrico_tiktok_campaign_id', 'tiktokCampaignExternalId'],
  ['metrico_tiktok_adgroup_id', 'tiktokAdGroupExternalId'],
  ['metrico_tiktok_ad_id', 'tiktokAdExternalId'],
  ['metrico_tiktok_creative_id', 'tiktokCreativeExternalId'],

];

function truncate(value: string | null, maxLength: number): string | undefined {
  const normalized = value?.trim();
  if (!normalized) return undefined;
  return normalized.slice(0, maxLength);
}

// Named parameters can still be misused to carry PII. Reject email/URL/control-like values
// rather than retaining arbitrary query contents under an attribution label.
export function sanitizeAttributionValue(
  value: string | null | undefined,
  click = false,
): string | undefined {
  const v = value?.trim();
  if (!v || v.includes('@') || /https?:\/\//i.test(v) || [...v].some((c) => c.charCodeAt(0) < 32))
    return undefined;
  if (click && !isUsableClickId(v)) return undefined;
  return v;
}

export const MAX_CLICK_ID_LENGTH = 512;

// A click ID is kept exactly as received or omitted. Never repair it: a truncated
// value or an unresolved ad-platform placeholder is a made-up identifier, not a click.
// Keep extensions/stride-pixel/src/index.js (isUsableClickId) in step with this rule.
export function isUsableClickId(value: string): boolean {
  if (value.length > MAX_CLICK_ID_LENGTH || !/^[A-Za-z0-9._~-]+$/.test(value)) return false;
  if (/^(null|undefined|nan)$/i.test(value)) return false;
  // Unresolved macros such as __CLICKID__ (brace macros fail the character set above).
  return !/^_{2,}[A-Za-z0-9._~-]*_{2,}$/.test(value);
}

export function isStorefrontBehaviorCaptureAllowed(consentState: StorefrontConsentState) {
  return consentState === 'GRANTED' || consentState === 'NOT_REQUIRED';
}

export function sanitizeStorefrontUrl(value: string | null | undefined): string | null {
  if (!value) return null;

  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

    url.username = '';
    url.password = '';
    const path = decodeURIComponent(url.pathname);
    const privatePath = path.match(/^\/(?:\d+\/)?(checkouts?|account|orders)(?:\/|$)/i);
    if (privatePath) url.pathname = '/' + privatePath[1]!.toLowerCase();
    else if (/^\/cart\/c(?:\/|$)/i.test(path)) url.pathname = '/cart';
    url.search = '';
    url.hash = '';

    return url.toString();
  } catch {
    return null;
  }
}

export function extractStorefrontAttribution(
  value: string | null | undefined,
): StorefrontAttributionInput {
  if (!value) return {};

  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return {};

    const attribution: StorefrontAttributionInput = {};

    for (const [queryKey, outputKey] of ATTRIBUTION_QUERY_KEYS) {
      const raw = url.searchParams.get(queryKey)?.trim();
      if (!raw) continue;

      if (outputKey.endsWith('ExternalId')) {
        if (raw.length > 128 || !/^\d+$/.test(raw)) continue;
        attribution[outputKey] = raw;
        continue;
      }

      const isClick = outputKey.endsWith('ClickId');
      // Overlong click IDs are omitted, not cut to length.
      if (isClick && raw.length > MAX_CLICK_ID_LENGTH) continue;
      const normalized = sanitizeAttributionValue(truncate(raw, isClick ? MAX_CLICK_ID_LENGTH : 255), isClick);
      if (normalized) attribution[outputKey] = normalized;
    }

    // TikTok's native URL builder uses utm_id for the numeric campaign ID.
    // Only interpret it for an explicitly TikTok-labelled URL, and keep an
    // existing dedicated Metrico campaign identifier authoritative.
    if (!attribution.tiktokCampaignExternalId && url.searchParams.get('utm_source')?.trim().toLowerCase() === 'tiktok') {
      const id = url.searchParams.get('utm_id')?.trim();
      if (id && id.length <= 128 && /^\d+$/.test(id)) attribution.tiktokCampaignExternalId = id;
    }
    return attribution;
  } catch {
    return {};
  }
}

export function calculatePixelRetentionExpiresAt(
  receivedAt: Date,
  retentionDays = PIXEL_DEFAULT_RETENTION_DAYS,
): Date {
  if (
    !Number.isInteger(retentionDays) ||
    retentionDays < 1 ||
    retentionDays > PIXEL_MAX_RETENTION_DAYS
  ) {
    throw new RangeError(
      `retentionDays must be an integer between 1 and ${PIXEL_MAX_RETENTION_DAYS}`,
    );
  }

  return new Date(receivedAt.getTime() + retentionDays * DAY_MS);
}
