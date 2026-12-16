/**
 * Meta Ad Library links for the Brain's competitors (AHM-305). Pure. Metrico only builds the link: it never fetches, stores
 * or scrapes anything from the Ad Library. The parameter names are in one place so they are easy to fix if Meta changes them.
 */
export const AD_LIBRARY = {
  base: 'https://www.facebook.com/ads/library/',
  params: { status: 'active_status', adType: 'ad_type', country: 'country', pageId: 'view_all_page_id', query: 'q', searchType: 'search_type', mediaType: 'media_type' },
  values: { active: 'active', allAds: 'all', anyMedia: 'all', keyword: 'keyword_unordered', allCountries: 'ALL' },
} as const;

/** The country an ad search starts in, from the store's timezone. Unknown timezones search every country. */
const TIMEZONE_COUNTRY: Record<string, string> = {
  'Africa/Cairo': 'EG',
  'Asia/Riyadh': 'SA',
  'Asia/Dubai': 'AE',
  'Asia/Kuwait': 'KW',
  'Asia/Qatar': 'QA',
  'Asia/Bahrain': 'BH',
  'Asia/Muscat': 'OM',
  'Asia/Amman': 'JO',
  'Asia/Beirut': 'LB',
  'Africa/Casablanca': 'MA',
  'Africa/Tunis': 'TN',
  'Africa/Algiers': 'DZ',
  'Africa/Lagos': 'NG',
  'Europe/London': 'GB',
  'Europe/Istanbul': 'TR',
};
export const countryFromTimezone = (timezone: string | null | undefined): string => (timezone ? TIMEZONE_COUNTRY[timezone] : undefined) ?? AD_LIBRARY.values.allCountries;

const FACEBOOK_HOST = /^(?:[a-z0-9-]+\.)?(?:facebook\.com|fb\.com|fb\.me)$/i;
/** True when the value is an http(s) link on facebook.com (or fb.com / fb.me). */
export function isFacebookUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && FACEBOOK_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

export interface CompetitorLinkInput {
  name: string;
  /** The Facebook page's numeric ID, when the merchant knows it. */
  pageId?: string | undefined;
}

/** "Open in Meta Ad Library": the page-ID view when the ID is known, else a keyword search on the name. Active ads, all types. */
export function adLibraryUrl(competitor: CompetitorLinkInput, country: string): string {
  const { params, values } = AD_LIBRARY;
  const search = new URLSearchParams({ [params.status]: values.active, [params.adType]: values.allAds, [params.country]: country, [params.mediaType]: values.anyMedia });
  if (competitor.pageId && /^\d{5,25}$/.test(competitor.pageId)) {
    search.set(params.pageId, competitor.pageId);
  } else {
    search.set(params.searchType, values.keyword);
    search.set(params.query, competitor.name);
  }
  return `${AD_LIBRARY.base}?${search.toString()}`;
}
