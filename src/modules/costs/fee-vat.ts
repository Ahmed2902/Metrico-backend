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

/** What leaves the bank for a bill: the amount as entered, plus VAT that comes on top of it. Whoever gets that VAT back has paid it first. */
export const billTotal = (amount: number, bill: { vatPercent?: number | null; vatOnTop?: boolean }, unit: number): number =>
  bill.vatPercent && bill.vatOnTop ? Math.round((amount + vatOfBill(amount, bill.vatPercent, true, unit)) * unit) / unit : amount;

/**
 * What an expense costs the business. VAT it gets back is no cost, so VAT inside the amount comes off. VAT it does not get back is one, so
 * VAT on top of the amount is added. Without a rate, or while the merchant has not answered, the amount counts as it was entered.
 */
export function expenseCost(amount: number, bill: { vatPercent?: number | null; vatOnTop?: boolean }, getsVatBack: boolean | null, unit: number): number {
  if (getsVatBack === null || !bill.vatPercent || getsVatBack === (bill.vatOnTop ?? false)) return amount;
  const vat = vatOfBill(amount, bill.vatPercent, bill.vatOnTop ?? false, unit);
  return Math.round((getsVatBack ? amount - vat : amount + vat) * unit) / unit;
}
