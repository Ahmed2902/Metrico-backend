interface Reported { conversions: number | null; conversionValue: number | null }

/** The platform counted sales on this row and gave no value for them. A row without sales misses nothing. */
export const salesValueMissing = (row: Reported): boolean => row.conversionValue === null && (row.conversions ?? 0) > 0;

/**
 * The sales value of many rows. Null when no row has one, and when one row has sales without a value: a part of the value over all
 * of the spend would read as a low return.
 */
export function totalSalesValue(rows: readonly Reported[]): number | null {
  if (rows.some(salesValueMissing) || rows.every((row) => row.conversionValue === null)) return null;
  return rows.reduce((sum, row) => sum + (row.conversionValue ?? 0), 0);
}
