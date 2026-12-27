import { feeParts, type FeeVatMode } from '../costs/index.js';

type Amount = { toString(): string } | null;

/** What the courier takes from a payout for a fee it reported, the VAT on it included when the merchant said there is some. */
export const courierKeeps = (fee: Amount, connection: { feeVat: FeeVatMode | null; feeVatPercent: Amount }): number | null =>
  fee === null ? null : feeParts(Number(fee.toString()), { vat: connection.feeVat, percent: connection.feeVatPercent === null ? null : Number(connection.feeVatPercent.toString()) }).paid;
