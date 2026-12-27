/** What a gateway took from one payment, in major units. */
export interface GatewayFee {
  /** Everything taken, VAT included. */
  feeAmount: number;
  /** The VAT in it. Null: the gateway did not say. */
  feeVatAmount: number | null;
  /** What it pays out for this payment. */
  settledAmount: number;
}

/**
 * Neither Paymob nor Kashier says whether the fee it reports has the VAT inside. So the figures are used only when they agree with each
 * other to the cent: the payment less the payout is the fee plus the VAT, or the fee alone. Anything else is null (Unknown), never a
 * guess and never 0.
 */
export function gatewayFee(amount: number | null, reported: { fee: number | null; vat: number | null; settled: number | null }): GatewayFee | null {
  const { fee, vat, settled } = reported;
  if (amount === null || fee === null || settled === null || fee < 0 || settled < 0 || (vat !== null && vat < 0)) return null;
  const cents = (value: number) => Math.round(value * 100);
  const taken = cents(amount - settled);
  if (vat !== null && taken === cents(fee + vat)) return { feeAmount: taken / 100, feeVatAmount: cents(vat) / 100, settledAmount: settled };
  // The VAT is part of the fee.
  if (taken === cents(fee) && (vat === null || cents(vat) <= taken)) return { feeAmount: taken / 100, feeVatAmount: vat === null ? null : cents(vat) / 100, settledAmount: settled };
  return null;
}
