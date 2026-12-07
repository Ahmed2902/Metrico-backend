/**
 * Egypt's 27 governorates (AHM-192, 04.0). The code is the ISO 3166-2:EG suffix, which is also what Shopify sends as
 * `provinceCode`. Aliases are spellings merchants and customers actually type, in English and Arabic, before the
 * normaliser folds case, diacritics, hamza and ta marbuta, so list one form of each.
 */
export interface Governorate {
  code: string;
  name: string;
  nameAr: string;
  aliases: string[];
}

export const EGYPT_GOVERNORATES: readonly Governorate[] = [
  { code: 'ALX', name: 'Alexandria', nameAr: 'الإسكندرية', aliases: ['Alex', 'Iskandariya', 'Al Iskandariyah', 'الاسكندريه'] },
  { code: 'ASN', name: 'Aswan', nameAr: 'أسوان', aliases: ['Aswan Governorate', 'اسوان'] },
  { code: 'AST', name: 'Asyut', nameAr: 'أسيوط', aliases: ['Assiut', 'Asyout', 'Assyut', 'Asiut', 'اسيوط'] },
  { code: 'BA', name: 'Red Sea', nameAr: 'البحر الأحمر', aliases: ['Al Bahr al Ahmar', 'Bahr Ahmar', 'البحر الاحمر'] },
  { code: 'BH', name: 'Beheira', nameAr: 'البحيرة', aliases: ['Behera', 'Beheira Governorate', 'Buhayra', 'Al Buhayrah', 'Elbehira', 'البحيره'] },
  { code: 'BNS', name: 'Beni Suef', nameAr: 'بني سويف', aliases: ['Bani Suwayf', 'Beni Sweif', 'Beni Souef', 'Bani Swef', 'بنى سويف'] },
  { code: 'C', name: 'Cairo', nameAr: 'القاهرة', aliases: ['Al Qahirah', 'Qahira', 'Cairo Governorate', 'القاهره'] },
  { code: 'DK', name: 'Dakahlia', nameAr: 'الدقهلية', aliases: ['Dakahleya', 'Daqahliyah', 'Ad Daqahliyah', 'Dakahlya', 'الدقهليه'] },
  { code: 'DT', name: 'Damietta', nameAr: 'دمياط', aliases: ['Dumyat', 'Domiat'] },
  { code: 'FYM', name: 'Faiyum', nameAr: 'الفيوم', aliases: ['Fayoum', 'Fayyum', 'Al Fayyum', 'Fayum'] },
  { code: 'GH', name: 'Gharbia', nameAr: 'الغربية', aliases: ['Gharbiyya', 'Gharbeya', 'Al Gharbiyah', 'Gharbiya', 'الغربيه'] },
  { code: 'GZ', name: 'Giza', nameAr: 'الجيزة', aliases: ['Al Jizah', 'Gizeh', 'Giza Governorate', 'الجيزه'] },
  { code: 'IS', name: 'Ismailia', nameAr: 'الإسماعيلية', aliases: ['Ismailiya', 'Ismailiyah', 'Al Ismailiyah', 'الاسماعيلية', 'الاسماعيليه'] },
  { code: 'JS', name: 'South Sinai', nameAr: 'جنوب سيناء', aliases: ['Janub Sina', 'Sinai South', 'S Sinai', 'جنوب سينا'] },
  { code: 'KB', name: 'Qalyubia', nameAr: 'القليوبية', aliases: ['Qalyubiyya', 'Kalyoubia', 'Qalubia', 'Qaliubiya', 'Al Qalyubiyah', 'Qalyoubia', 'القليوبيه'] },
  { code: 'KFS', name: 'Kafr el-Sheikh', nameAr: 'كفر الشيخ', aliases: ['Kafr El Sheikh', 'Kafr ash Shaykh', 'Kafrelsheikh', 'Kafr Elsheikh', 'Kafr Al Sheikh'] },
  { code: 'KN', name: 'Qena', nameAr: 'قنا', aliases: ['Qina', 'Kena'] },
  { code: 'LX', name: 'Luxor', nameAr: 'الأقصر', aliases: ['Al Uqsur', 'Aqsur', 'Luqsor', 'الاقصر'] },
  { code: 'MN', name: 'Minya', nameAr: 'المنيا', aliases: ['Menia', 'Minia', 'Al Minya', 'El Minya'] },
  { code: 'MNF', name: 'Monufia', nameAr: 'المنوفية', aliases: ['Menofia', 'Minufiyya', 'Al Minufiyah', 'Menoufia', 'Monofia', 'المنوفيه'] },
  { code: 'MT', name: 'Matrouh', nameAr: 'مطروح', aliases: ['Matruh', 'Marsa Matrouh', 'Marsa Matruh'] },
  { code: 'PTS', name: 'Port Said', nameAr: 'بورسعيد', aliases: ['Bur Said', 'Portsaid', 'بور سعيد'] },
  { code: 'SHG', name: 'Sohag', nameAr: 'سوهاج', aliases: ['Suhag', 'Sohaj', 'Souhag'] },
  { code: 'SHR', name: 'Sharqia', nameAr: 'الشرقية', aliases: ['Sharkia', 'Sharqiyya', 'Ash Sharqiyah', 'Sharkeya', 'Sharqeya', 'الشرقيه'] },
  { code: 'SIN', name: 'North Sinai', nameAr: 'شمال سيناء', aliases: ['Shamal Sina', 'Sinai North', 'N Sinai', 'شمال سينا'] },
  { code: 'SUZ', name: 'Suez', nameAr: 'السويس', aliases: ['As Suways', 'Suez Governorate'] },
  { code: 'WAD', name: 'New Valley', nameAr: 'الوادي الجديد', aliases: ['Al Wadi al Jadid', 'Wadi El Gedid', 'El Wadi El Gedid', 'Wadi Gedid', 'الوادى الجديد'] },
];

/**
 * Well-known cities and districts that name exactly one governorate. Used only when Shopify gave no usable province;
 * the match is labelled `CITY`. Anything ambiguous is left out on purpose: an unknown region is better than a wrong one.
 */
export const EGYPT_CITY_GOVERNORATE: Readonly<Record<string, string>> = {
  'new cairo': 'C',
  'nasr city': 'C',
  maadi: 'C',
  heliopolis: 'C',
  shorouk: 'C',
  'el shorouk': 'C',
  zamalek: 'C',
  rehab: 'C',
  'el rehab': 'C',
  '6th of october': 'GZ',
  'sixth of october': 'GZ',
  'october city': 'GZ',
  'sheikh zayed': 'GZ',
  dokki: 'GZ',
  mohandessin: 'GZ',
  haram: 'GZ',
  faisal: 'GZ',
  obour: 'KB',
  banha: 'KB',
  mansoura: 'DK',
  tanta: 'GH',
  zagazig: 'SHR',
  '10th of ramadan': 'SHR',
  hurghada: 'BA',
  'sharm el sheikh': 'JS',
  'el arish': 'SIN',
  'borg el arab': 'ALX',
  'shebin el kom': 'MNF',
  'new damietta': 'DT',
  'ain sokhna': 'SUZ',
};
