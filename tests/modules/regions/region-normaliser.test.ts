import { describe, expect, it } from 'vitest';

import { EGYPT_GOVERNORATES } from '../../../src/modules/regions/egypt-governorates.js';
import { foldRegionText, normaliseRegion, regionHierarchy, UNKNOWN_REGION } from '../../../src/modules/regions/region-normaliser.js';

const eg = (province: string, extra: Record<string, string> = {}) => normaliseRegion({ countryCode: 'EG', province, ...extra });

describe('Egypt governorate spellings (AHM-192)', () => {
  // [input, expected key]
  const table: Array<[string, string]> = [
    ['Cairo', 'EG-C'], ['cairo', 'EG-C'], ['CAIRO', 'EG-C'], ['القاهرة', 'EG-C'], ['القاهره', 'EG-C'], ['Cairo Governorate', 'EG-C'], ['محافظة القاهرة', 'EG-C'], ['Al Qahirah', 'EG-C'],
    ['Giza', 'EG-GZ'], ['الجيزة', 'EG-GZ'], ['الجيزه', 'EG-GZ'], ['Al Jizah', 'EG-GZ'], ['Gizeh', 'EG-GZ'],
    ['Alexandria', 'EG-ALX'], ['الإسكندرية', 'EG-ALX'], ['الاسكندرية', 'EG-ALX'], ['الاسكندريه', 'EG-ALX'], ['Alex', 'EG-ALX'],
    ['Qalyubia', 'EG-KB'], ['Kalyoubia', 'EG-KB'], ['القليوبية', 'EG-KB'], ['Al Qalyubiyah', 'EG-KB'],
    ['Dakahlia', 'EG-DK'], ['Dakahleya', 'EG-DK'], ['الدقهلية', 'EG-DK'],
    ['Sharqia', 'EG-SHR'], ['Sharkia', 'EG-SHR'], ['الشرقية', 'EG-SHR'], ['Ash Sharqiyah', 'EG-SHR'],
    ['Gharbia', 'EG-GH'], ['Gharbiyya', 'EG-GH'], ['الغربية', 'EG-GH'],
    ['Monufia', 'EG-MNF'], ['Menofia', 'EG-MNF'], ['المنوفية', 'EG-MNF'],
    ['Beheira', 'EG-BH'], ['Behera', 'EG-BH'], ['El Beheira', 'EG-BH'], ['البحيرة', 'EG-BH'],
    ['Kafr el-Sheikh', 'EG-KFS'], ['Kafr El Sheikh', 'EG-KFS'], ['Kafrelsheikh', 'EG-KFS'], ['كفر الشيخ', 'EG-KFS'],
    ['Faiyum', 'EG-FYM'], ['Fayoum', 'EG-FYM'], ['El Fayoum', 'EG-FYM'], ['الفيوم', 'EG-FYM'],
    ['Beni Suef', 'EG-BNS'], ['Bani Suwayf', 'EG-BNS'], ['بني سويف', 'EG-BNS'], ['بنى سويف', 'EG-BNS'],
    ['Minya', 'EG-MN'], ['Menia', 'EG-MN'], ['El Minya', 'EG-MN'], ['المنيا', 'EG-MN'],
    ['Asyut', 'EG-AST'], ['Assiut', 'EG-AST'], ['أسيوط', 'EG-AST'], ['اسيوط', 'EG-AST'],
    ['Sohag', 'EG-SHG'], ['Suhag', 'EG-SHG'], ['سوهاج', 'EG-SHG'],
    ['Qena', 'EG-KN'], ['Qina', 'EG-KN'], ['قنا', 'EG-KN'],
    ['Luxor', 'EG-LX'], ['الأقصر', 'EG-LX'], ['الاقصر', 'EG-LX'],
    ['Aswan', 'EG-ASN'], ['أسوان', 'EG-ASN'], ['اسوان', 'EG-ASN'],
    ['Red Sea', 'EG-BA'], ['البحر الأحمر', 'EG-BA'], ['البحر الاحمر', 'EG-BA'],
    ['New Valley', 'EG-WAD'], ['الوادي الجديد', 'EG-WAD'], ['الوادى الجديد', 'EG-WAD'],
    ['Matrouh', 'EG-MT'], ['Matruh', 'EG-MT'], ['مطروح', 'EG-MT'],
    ['North Sinai', 'EG-SIN'], ['شمال سيناء', 'EG-SIN'],
    ['South Sinai', 'EG-JS'], ['جنوب سيناء', 'EG-JS'],
    ['Port Said', 'EG-PTS'], ['Portsaid', 'EG-PTS'], ['بورسعيد', 'EG-PTS'], ['بور سعيد', 'EG-PTS'],
    ['Suez', 'EG-SUZ'], ['السويس', 'EG-SUZ'],
    ['Ismailia', 'EG-IS'], ['Ismailiya', 'EG-IS'], ['الإسماعيلية', 'EG-IS'], ['الاسماعيلية', 'EG-IS'],
    ['Damietta', 'EG-DT'], ['Dumyat', 'EG-DT'], ['دمياط', 'EG-DT'],
  ];

  it.each(table)('maps %s to %s', (input, key) => {
    expect(eg(input)).toMatchObject({ status: 'MATCHED', regionKey: key, countryCode: 'EG', method: 'PROVINCE_NAME' });
  });

  it('covers every governorate and has no ambiguous alias (the table builds)', () => {
    expect(EGYPT_GOVERNORATES).toHaveLength(27);
    const covered = new Set(table.map(([, key]) => key));
    for (const g of EGYPT_GOVERNORATES) expect(covered.has(`EG-${g.code}`), g.code).toBe(true);
  });

  it('matches Shopify province codes, with or without the country prefix', () => {
    expect(normaliseRegion({ countryCode: 'EG', provinceCode: 'C' })).toMatchObject({ regionKey: 'EG-C', method: 'PROVINCE_CODE' });
    expect(normaliseRegion({ countryCode: 'EG', provinceCode: 'ALX' })).toMatchObject({ regionKey: 'EG-ALX' });
    expect(normaliseRegion({ countryCode: 'EG', provinceCode: 'EG-GZ' })).toMatchObject({ regionKey: 'EG-GZ' });
    expect(normaliseRegion({ provinceCode: 'EG-SHR' })).toMatchObject({ regionKey: 'EG-SHR' });
  });

  it('does not read a bare code as Egyptian when the country is missing', () => {
    expect(normaliseRegion({ provinceCode: 'C' })).toMatchObject({ status: 'UNKNOWN', regionKey: null, name: UNKNOWN_REGION });
  });

  it('prefers the province code over a conflicting name', () => {
    expect(normaliseRegion({ countryCode: 'EG', provinceCode: 'GZ', province: 'Cairo' })).toMatchObject({ regionKey: 'EG-GZ' });
  });

  it('falls back to the governorate typed into the city field, then to well-known cities', () => {
    expect(normaliseRegion({ countryCode: 'EG', city: 'Alexandria' })).toMatchObject({ regionKey: 'EG-ALX', method: 'PROVINCE_NAME' });
    expect(normaliseRegion({ countryCode: 'EG', city: 'New Cairo' })).toMatchObject({ regionKey: 'EG-C', method: 'CITY' });
    expect(normaliseRegion({ countryCode: 'EG', city: '6th of October' })).toMatchObject({ regionKey: 'EG-GZ', method: 'CITY' });
    expect(normaliseRegion({ countryCode: 'EG', province: '', city: 'المنصورة' })).toMatchObject({ status: 'COUNTRY_ONLY' });
  });
});

describe('unknown regions stay unknown (never guessed)', () => {
  it('returns Unknown region for empty, nonsense and near-miss input', () => {
    for (const raw of [{}, { province: '' }, { province: 'Atlantis' }, { province: 'Cairoo' }, { city: 'Springfield' }]) {
      expect(normaliseRegion(raw)).toMatchObject({ status: 'UNKNOWN', method: 'NONE', regionKey: null, name: UNKNOWN_REGION });
    }
  });

  it('knows the country but not the governorate when only Egypt is certain', () => {
    expect(eg('Narnia')).toMatchObject({ status: 'COUNTRY_ONLY', countryCode: 'EG', regionKey: null, name: UNKNOWN_REGION });
  });

  it('gives other countries no governorate, whatever the province says', () => {
    expect(normaliseRegion({ countryCode: 'SA', province: 'Cairo' })).toMatchObject({ status: 'COUNTRY_ONLY', countryCode: 'SA', regionKey: null });
    expect(normaliseRegion({ countryCode: 'US', provinceCode: 'C' })).toMatchObject({ regionKey: null });
  });

  it('ignores a malformed country code, and a matched governorate implies Egypt', () => {
    expect(normaliseRegion({ countryCode: 'Egypt', province: 'Giza' })).toMatchObject({ regionKey: 'EG-GZ', countryCode: 'EG' });
    expect(normaliseRegion({ countryCode: 'Egypt', province: 'Atlantis' })).toMatchObject({ status: 'UNKNOWN', countryCode: null });
  });
});

describe('the output carries only region names', () => {
  it('has no field that could hold an address, name or phone', () => {
    const out = normaliseRegion({ countryCode: 'EG', province: 'Cairo', city: 'Maadi' }) as Record<string, unknown>;
    expect(Object.keys(out).sort()).toEqual(['countryCode', 'method', 'name', 'nameAr', 'regionKey', 'status']);
  });

  it('exposes the hierarchy with names only', () => {
    const h = regionHierarchy();
    expect(h.countries[0]!.governorates).toHaveLength(27);
    expect(h.countries[0]!.governorates[0]).toEqual({ key: 'EG-ALX', name: 'Alexandria', nameAr: 'الإسكندرية' });
    expect(h.unknownLabel).toBe('Unknown region');
  });
});

describe('foldRegionText', () => {
  it('folds case, diacritics, hamza, ya, ta marbuta, punctuation and articles', () => {
    expect(foldRegionText('Kafr El-Sheikh')).toBe('kafr el sheikh');
    expect(foldRegionText('  El  Fayoum ')).toBe('fayoum');
    expect(foldRegionText('الْإِسْكَنْدَرِيَّة')).toBe(foldRegionText('الاسكندريه'));
    expect(foldRegionText('محافظة الجيزة')).toBe(foldRegionText('الجيزه'));
  });
});
