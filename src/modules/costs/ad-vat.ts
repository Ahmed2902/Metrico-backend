/**
 * VAT on the bills of Meta, TikTok and Google (docs/VAT.md). Pure. The platforms report spend without it, so the merchant says the rate.
 * It always leaves the bank. It is a cost only of a business that does not get VAT back. ROAS keeps the spend the platform reports.
 */
export type AdVatRates = ReadonlyMap<string, number>;
export interface StoreAdVat {
  getsVatBack?: boolean | null;
  adBillVats?: ReadonlyArray<{ provider: string; percent: { toString(): string } | number }>;
}
export const AD_VAT_SELECT = { getsVatBack: true, adBillVats: { select: { provider: true, percent: true } } } as const;

/** What the merchant said per platform, 0 included. */
export const adVatRates = (store: StoreAdVat | null | undefined): AdVatRates => new Map((store?.adBillVats ?? []).map((row) => [row.provider, Number(row.percent)]));

/** The rates that count in profit. Null: none does. */
export function adVatCostRates(store: StoreAdVat | null | undefined): AdVatRates | null {
  const rates = adVatRates(store);
  return store?.getsVatBack === false && [...rates.values()].some((percent) => percent > 0) ? rates : null;
}

/** Spend with the VAT the platform puts on top of it. */
export const adBill = (spend: number, provider: string, rates: AdVatRates) => Math.round(spend * (100 + (rates.get(provider) ?? 0)) * 10_000) / 1_000_000;
