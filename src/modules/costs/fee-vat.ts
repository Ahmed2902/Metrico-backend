/**
 * VAT on a fee a courier or a payment company takes (AHM-330, docs/VAT.md). Pure.
 *
 *  - `paid`: what leaves the business, for payouts and money owed.
 *  - `cost`: what counts in profit. VAT the business gets back is not a cost. Not said: the fee as it was reported.
 */
export type FeeVatMode = 'NONE' | 'INSIDE' | 'ON_TOP';
export interface FeeVatRule {
  vat: FeeVatMode | null;
  percent: number | null;
}

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** What a reported fee is made of. `vat` null: nobody said whether there is VAT, so `net` is not known either. */
export function feeParts(fee: number, { vat, percent }: FeeVatRule): { net: number | null; vat: number | null; paid: number } {
  if (vat === null) return { net: null, vat: null, paid: fee };
  if (vat === 'NONE' || !percent) return { net: fee, vat: 0, paid: fee };
  const amount = round((fee * percent) / (vat === 'ON_TOP' ? 100 : 100 + percent));
  return vat === 'ON_TOP' ? { net: fee, vat: amount, paid: round(fee + amount) } : { net: round(fee - amount), vat: amount, paid: fee };
}

/** The part of a reported fee that is a cost of the business. */
export function feeCost(fee: number, rule: FeeVatRule, getsVatBack: boolean | null): number {
  const parts = feeParts(fee, rule);
  if (getsVatBack === null) return fee;
  return getsVatBack ? (parts.net ?? fee) : parts.paid;
}

/** The VAT of a bill: 114 at 14% has 14 inside, 100 at 14% has 14 on top. */
export const vatOfBill = (amount: number, percent: number, onTop: boolean, unit: number) => Math.round(((amount * percent) / (onTop ? 100 : 100 + percent)) * unit) / unit;

/**
 * The part of an expense that is a cost of the business: VAT it gets back is not. Only what the merchant said comes off: without a rate,
 * or without "we get VAT back", the amount counts as it was entered. VAT on top of the amount is not in it to begin with.
 */
export const expenseCost = (amount: number, bill: { vatPercent?: number | null; vatOnTop?: boolean }, getsVatBack: boolean, unit: number) =>
  getsVatBack && bill.vatPercent && !bill.vatOnTop ? Math.round((amount - vatOfBill(amount, bill.vatPercent, false, unit)) * unit) / unit : amount;
