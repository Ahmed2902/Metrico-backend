import { EGYPT_CITY_GOVERNORATE, EGYPT_GOVERNORATES, type Governorate } from './egypt-governorates.js';

/**
 * One region hierarchy (country, governorate or state, city) for Ads, Money, Delivery and Customers (AHM-192).
 *
 * Input is only what Shopify gives at region level: country code, province name, province code, city. Output is a stable
 * region key and names. The raw values stay with whoever stores them, for audit. A region that cannot be matched stays
 * "Unknown region"; it is never guessed. Never takes a street address, name or phone, and returns none.
 */
export const UNKNOWN_REGION = 'Unknown region';

export interface RawRegion {
  countryCode?: string | null;
  province?: string | null;
  provinceCode?: string | null;
  city?: string | null;
}

export type RegionStatus = 'MATCHED' | 'COUNTRY_ONLY' | 'UNKNOWN';
export type RegionMethod = 'PROVINCE_CODE' | 'PROVINCE_NAME' | 'CITY' | 'NONE';

export interface NormalisedRegion {
  status: RegionStatus;
  method: RegionMethod;
  countryCode: string | null;
  /** `EG-C` style key for a matched governorate; null otherwise. */
  regionKey: string | null;
  /** English name, or "Unknown region". */
  name: string;
  nameAr: string | null;
}

const ARABIC_DIACRITICS = /[ً-ٰٟـ]/g;
const NOISE_WORDS = new Set(['governorate', 'province', 'state', 'region', 'محافظه', 'محافظة']);
const ARTICLES = new Set(['al', 'el', 'ash', 'ad', 'as', 'at', 'an', 'ar']);

/** Folds case, Arabic diacritics, hamza forms, ya and ta marbuta, punctuation and a leading article. */
export function foldRegionText(value: string): string {
  const base = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((word) => word && !NOISE_WORDS.has(word));
  if (base.length > 1 && ARTICLES.has(base[0]!)) base.shift();
  const first = base[0];
  // The Arabic article is glued to the word: strip it only when something remains.
  if (first && first.length > 2 && first.startsWith('ال')) base[0] = first.slice(2);
  return base.join(' ');
}

const BY_CODE = new Map(EGYPT_GOVERNORATES.map((g) => [g.code, g]));
const BY_NAME = new Map<string, Governorate>();
for (const g of EGYPT_GOVERNORATES) {
  for (const form of [g.name, g.nameAr, ...g.aliases]) {
    const key = foldRegionText(form);
    const existing = BY_NAME.get(key);
    if (existing && existing.code !== g.code) throw new Error(`Region alias "${form}" is ambiguous`);
    BY_NAME.set(key, g);
  }
}
const CITY_TO_CODE = new Map(Object.entries(EGYPT_CITY_GOVERNORATE).map(([city, code]) => [foldRegionText(city), code]));

const clean = (value: string | null | undefined) => (value ?? '').trim();

function provinceCodeOf(value: string): string {
  return value.toUpperCase().replace(/^EG[-_ ]?/, '').replace(/[^A-Z]/g, '');
}

function matched(g: Governorate, method: RegionMethod): NormalisedRegion {
  return { status: 'MATCHED', method, countryCode: 'EG', regionKey: `EG-${g.code}`, name: g.name, nameAr: g.nameAr };
}

export function normaliseRegion(raw: RawRegion): NormalisedRegion {
  const country = clean(raw.countryCode).toUpperCase();
  const countryCode = /^[A-Z]{2}$/.test(country) ? country : null;
  const unknown: NormalisedRegion = { status: 'UNKNOWN', method: 'NONE', countryCode, regionKey: null, name: UNKNOWN_REGION, nameAr: null };

  // A country other than Egypt, or none, gets no governorate: only Egypt has a table so far.
  if (countryCode !== null && countryCode !== 'EG') return { ...unknown, status: 'COUNTRY_ONLY' };

  // A bare code like "C" means nothing without its country; with no country it counts only when prefixed "EG-".
  const rawCode = clean(raw.provinceCode);
  const code = provinceCodeOf(rawCode);
  const byCode = code && (countryCode === 'EG' || /^EG[-_ ]/i.test(rawCode)) ? BY_CODE.get(code) : undefined;
  if (byCode) return matched(byCode, 'PROVINCE_CODE');

  const province = clean(raw.province);
  if (province) {
    const byName = BY_NAME.get(foldRegionText(province));
    if (byName) return matched(byName, 'PROVINCE_NAME');
  }
  // Some stores type the governorate into the city field.
  const city = clean(raw.city);
  if (city) {
    const folded = foldRegionText(city);
    const asGovernorate = BY_NAME.get(folded);
    if (asGovernorate) return matched(asGovernorate, 'PROVINCE_NAME');
    const viaCity = CITY_TO_CODE.get(folded);
    if (viaCity) return matched(BY_CODE.get(viaCity)!, 'CITY');
  }

  // No match. Egypt is known to be the country only when the address says so.
  return countryCode === 'EG' ? { ...unknown, status: 'COUNTRY_ONLY' } : unknown;
}

/** The hierarchy as the API shows it: country, then governorates. Names only. */
export function regionHierarchy() {
  return {
    countries: [
      {
        code: 'EG',
        name: 'Egypt',
        nameAr: 'مصر',
        governorates: EGYPT_GOVERNORATES.map((g) => ({ key: `EG-${g.code}`, name: g.name, nameAr: g.nameAr })),
      },
    ],
    unknownLabel: UNKNOWN_REGION,
  };
}
