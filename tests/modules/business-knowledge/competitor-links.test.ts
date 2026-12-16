import { describe, expect, it } from 'vitest';

import { adLibraryUrl, countryFromTimezone, isFacebookUrl } from '../../../src/modules/business-knowledge/competitor-links.js';
import { sectionSchemas } from '../../../src/modules/business-knowledge/brain.schema.js';

const parse = (url: string) => new URL(url).searchParams;

describe('Meta Ad Library links (AHM-305)', () => {
  it('uses the page ID when known', () => {
    const url = adLibraryUrl({ name: 'Rival', pageId: '123456789' }, 'EG');
    expect(url.startsWith('https://www.facebook.com/ads/library/?')).toBe(true);
    expect(parse(url).get('view_all_page_id')).toBe('123456789');
    expect(parse(url).get('q')).toBeNull();
    expect(parse(url).get('country')).toBe('EG');
    expect(parse(url).get('active_status')).toBe('active');
    expect(parse(url).get('ad_type')).toBe('all');
  });

  it('falls back to a keyword search on the name', () => {
    const p = parse(adLibraryUrl({ name: 'Rival Shop' }, 'SA'));
    expect(p.get('q')).toBe('Rival Shop');
    expect(p.get('search_type')).toBe('keyword_unordered');
    expect(p.get('view_all_page_id')).toBeNull();
  });

  it('URL-encodes Arabic letters and spaces', () => {
    const url = adLibraryUrl({ name: 'متجر النيل' }, 'EG');
    expect(url).not.toContain(' ');
    expect(url).not.toContain('متجر');
    expect(parse(url).get('q')).toBe('متجر النيل');
  });

  it('takes the country from the store timezone, and searches everywhere when unknown', () => {
    expect(countryFromTimezone('Africa/Cairo')).toBe('EG');
    expect(countryFromTimezone('Mars/Base')).toBe('ALL');
    expect(countryFromTimezone(null)).toBe('ALL');
  });

  it('rejects a page link that is not a Facebook URL, with a clear message', () => {
    expect(isFacebookUrl('https://www.facebook.com/rival')).toBe(true);
    expect(isFacebookUrl('https://example.com/facebook.com')).toBe(false);
    expect(isFacebookUrl('https://evilfacebook.com/x')).toBe(false);
    const bad = sectionSchemas.COMPETITORS.safeParse({ items: [{ name: 'A', positioning: 'LOWER', facebookPage: 'https://example.com/a' }] });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad.error?.issues)).toContain('facebook.com page link');
    const ok = sectionSchemas.COMPETITORS.safeParse({ items: [{ name: 'A', positioning: 'LOWER', facebookPage: 'https://www.facebook.com/a', facebookPageId: '123456', priceNotes: [{ date: '2026-12-01', text: 'Bundle at 499' }] }] });
    expect(ok.success).toBe(true);
    expect(sectionSchemas.COMPETITORS.safeParse({ items: [{ name: 'A', positioning: 'LOWER', facebookPageId: 'abc' }] }).success).toBe(false);
  });
});
