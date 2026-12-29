/**
 * Ad spend of an account in another currency, in the store currency at the rate of the day it was spent (FX-02). A weekend uses the
 * last rate before it (FX-03). A day without a rate keeps its own currency, so whoever adds the rows up counts it as unknown.
 */
import { addDateDays } from '../../../lib/store-dates.js';
import { fxService } from '../../fx/index.js';

/** A rate comes out during or after its day. Up to this many days without one are "not out yet", the same patience as for the ad platforms' own numbers. */
const RATE_PATIENCE_DAYS = 4;

interface AdMoneyRow {
  date: string;
  currency: string | null;
  spend: number;
  conversionValue?: number | null;
}

const utcDay = (now: Date) => now.toISOString().slice(0, 10);

/** The last day of the past days a rate is out for. Null when there is none: the currency then cannot be converted at all, or rates stopped. */
export async function ratesKnownThrough(currency: string, storeCurrency: string, now: Date = new Date()): Promise<string | null> {
  const today = utcDay(now);
  const oldest = addDateDays(today, -RATE_PATIENCE_DAYS);
  const rateOf = await fxService.ratesBetween(currency, storeCurrency, oldest, today);
  for (let date = today; date >= oldest; date = addDateDays(date, -1)) if (rateOf(date).quality !== 'UNAVAILABLE') return date;
  return null;
}

/**
 * The rows with their money in the store currency. A day whose rate is not out yet is left out, as a day that was not read yet: the
 * notes of the channel say up to which day spend is known. Any other day without a rate comes back as it was, in its own currency.
 */
export async function inStoreCurrency<T extends AdMoneyRow>(rows: readonly T[], storeCurrency: string, now: Date = new Date()): Promise<T[]> {
  const foreign = [...new Set(rows.flatMap((row) => (row.currency !== null && row.currency !== storeCurrency ? [row.currency] : [])))];
  if (foreign.length === 0) return [...rows];
  const rates = new Map(
    await Promise.all(
      foreign.map(async (currency) => {
        const dates = rows.filter((row) => row.currency === currency).map((row) => row.date).sort();
        const [rateOf, through] = await Promise.all([fxService.ratesBetween(currency, storeCurrency, dates[0]!, dates.at(-1)!), ratesKnownThrough(currency, storeCurrency, now)]);
        return [currency, { rateOf, through }] as const;
      }),
    ),
  );
  return rows.flatMap((row) => {
    const known = row.currency === null ? undefined : rates.get(row.currency);
    if (!known) return [row];
    if (known.through !== null && row.date > known.through) return [];
    const found = known.rateOf(row.date);
    if (found.quality === 'UNAVAILABLE') return [row];
    const rate = Number(found.rate);
    return [{ ...row, currency: storeCurrency, spend: row.spend * rate, ...(row.conversionValue == null ? {} : { conversionValue: row.conversionValue * rate }) }];
  });
}
