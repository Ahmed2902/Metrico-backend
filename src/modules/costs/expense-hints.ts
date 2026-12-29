/** Hints that a cost may be entered twice (AHM-324). They never stop a save. Pure. */
export const EXPENSE_HINTS = ['ADS_ALREADY_COUNTED', 'COURIER_ALREADY_COUNTED', 'PAYMENT_FEES_ALREADY_COUNTED', 'STOCK_ALREADY_PLANNED', 'PACKAGING_ALREADY_COUNTED', 'SAME_NAME_EXISTS'] as const;
export type ExpenseHint = (typeof EXPENSE_HINTS)[number];

export interface HintSources {
  ads: boolean;
  courier: boolean;
  paymentFees: boolean;
  stock: boolean;
  /** A packaging cost per piece or per order is on. */
  packaging: boolean;
}

/** Lower case, single spaces, and one spelling for the Arabic letters people write in different ways. */
export const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const plain = (name: string) =>
  nameKey(name)
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');

const PACKAGING = /\b(packaging|packing (materials?|supplies|box(es)?|tape)|box(es)?|cartons?|mailers?|(poly ?|shipping )bags?|(bubble )?wrap(ping)?)\b/;
const PACKAGING_ARABIC = /تغليف|كرتون|كراتين|علب/;

// Arabic words are written as `plain` leaves them, and match inside a word because of its attached prefixes.
const WORDS: Array<{ hint: ExpenseHint; source: keyof HintSources; english: RegExp; arabic: RegExp }> = [
  { hint: 'ADS_ALREADY_COUNTED', source: 'ads', english: /\b(ads?|ad spend|advertis\w*|facebook|instagram|meta|tiktok|google ads|snapchat)\b/, arabic: /اعلان|فيسبوك|فيس بوك|انستجرام|انستقرام|تيك توك|جوجل ادز/ },
  { hint: 'COURIER_ALREADY_COUNTED', source: 'courier', english: /\b(courier|shipping|shipment\w*|delivery|deliveries|bosta|aramex|mylerz)\b/, arabic: /شحن|توصيل|بوسطه|ارامكس|مايلرز/ },
  { hint: 'PAYMENT_FEES_ALREADY_COUNTED', source: 'paymentFees', english: /\b(payment fees?|gateway|transaction fees?|processing fees?|paymob|stripe|kashier|fawry|paypal)\b/, arabic: /رسوم الدفع|بوابه الدفع|عموله الدفع|باي ?موب|فوري|كاشير/ },
  { hint: 'STOCK_ALREADY_PLANNED', source: 'stock', english: /\b(stock|inventory|suppliers?|fabrics?|merchandise|goods|raw materials?)\b/, arabic: /بضاعه|بضايع|بضائع|مخزون|مورد|خامات|قماش|اقمشه/ },
  { hint: 'PACKAGING_ALREADY_COUNTED', source: 'packaging', english: PACKAGING, arabic: PACKAGING_ARABIC },
];

/** Boxes, bags and the like, by their name. "Packing" alone is people, not material. */
export const isPackaging = (name: string): boolean => PACKAGING.test(plain(name)) || PACKAGING_ARABIC.test(plain(name));

/** `otherNames`: the other costs of the store that still go on. */
export function expenseHints(name: string, sources: HintSources, otherNames: readonly string[]): ExpenseHint[] {
  const text = plain(name);
  const hints = WORDS.filter((w) => sources[w.source] && (w.english.test(text) || w.arabic.test(text))).map((w) => w.hint);
  if (otherNames.some((other) => plain(other) === text)) hints.push('SAME_NAME_EXISTS');
  return hints;
}
