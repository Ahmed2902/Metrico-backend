import { describe, expect, it } from 'vitest';
import {
  calculatePixelRetentionExpiresAt,
  extractStorefrontAttribution,
  isStorefrontBehaviorCaptureAllowed,
  sanitizeStorefrontUrl,
} from '../../../../src/modules/tracking-core/privacy/pixel.privacy.js';

describe('Metrico Pixel privacy helpers', () => {
  it('captures behavior only when consent is granted or tracking is not required', () => {
    expect(isStorefrontBehaviorCaptureAllowed('GRANTED')).toBe(true);
    expect(isStorefrontBehaviorCaptureAllowed('NOT_REQUIRED')).toBe(true);
    expect(isStorefrontBehaviorCaptureAllowed('UNKNOWN')).toBe(false);
    expect(isStorefrontBehaviorCaptureAllowed('DENIED')).toBe(false);
  });

  it('strips query strings, fragments and credentials from stored URLs', () => {
    expect(
      sanitizeStorefrontUrl(
        'https://user:secret@store.example/products/shirt?utm_source=meta&email=a%40b.com#reviews',
      ),
    ).toBe('https://store.example/products/shirt');

    expect(sanitizeStorefrontUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeStorefrontUrl('not-a-url')).toBeNull();
  });

  it('extracts only allowlisted attribution parameters before URL sanitization', () => {
    expect(
      extractStorefrontAttribution(
        'https://store.example/products/shirt?utm_source=meta&utm_medium=paid_social&utm_campaign=summer&fbclid=fb-123&gclid=g-456&ttclid=tt-789&email=ignored%40example.com',
      ),
    ).toEqual({
      utmSource: 'meta',
      utmMedium: 'paid_social',
      utmCampaign: 'summer',
      metaClickId: 'fb-123',
      googleClickId: 'g-456',
      tiktokClickId: 'tt-789',
    });
  });

  it.each([
    ['an overlong value (not truncated)', 'A'.repeat(513)],
    ['the literal null', 'null'],
    ['the literal undefined', 'UNDEFINED'],
    ['an underscore macro', '__CLICKID__'],
    ['a brace macro', '{{fbclid}}'],
    ['a value with a space', 'abc def'],
  ])('omits a click ID that is %s and keeps the rest of the URL attribution', (_name, value) => {
    for (const key of ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid']) {
      const url = `https://store.example/?utm_source=meta&${key}=${encodeURIComponent(value)}`;
      expect(extractStorefrontAttribution(url)).toEqual({ utmSource: 'meta' });
    }
  });

  it('keeps a valid click ID exactly as received, including case and 512 characters', () => {
    const longest = 'aB1._~-'.repeat(73).slice(0, 512);
    expect(
      extractStorefrontAttribution(`https://store.example/?fbclid=AbC123_xYz-Q&gclid=${longest}`),
    ).toEqual({ metaClickId: 'AbC123_xYz-Q', googleClickId: longest });
  });

  it('uses the first value when a click ID parameter is repeated', () => {
    expect(extractStorefrontAttribution('https://store.example/?fbclid=first&fbclid=second')).toEqual({
      metaClickId: 'first',
    });
  });

  it('assigns a bounded retention expiry', () => {
    const receivedAt = new Date('2026-09-04T12:00:00.000Z');
    expect(calculatePixelRetentionExpiresAt(receivedAt).toISOString()).toBe(
      '2026-12-03T12:00:00.000Z',
    );

    expect(() => calculatePixelRetentionExpiresAt(receivedAt, 0)).toThrow(RangeError);
    expect(() => calculatePixelRetentionExpiresAt(receivedAt, 366)).toThrow(RangeError);
  });
});
