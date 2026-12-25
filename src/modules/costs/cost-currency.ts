import { fxService } from '../fx/index.js';
import type { Charge } from './operating-costs.js';

export type CostConverter = (amount: number, from: string, to: string, date: string) => Promise<{ amount: number; rate: string; rateDate: string; quality: string } | { unavailable: string }>;

type Convert = typeof fxService.convert;
const costConverter = (convert: (...args: [Parameters<Convert>[0], string, string, string]) => ReturnType<Convert>): CostConverter => async (amount, from, to, date) => {
  const result = await convert(String(amount), from, to, date);
  if (result.status === 'UNAVAILABLE') return { unavailable: result.reason };
  const rate = result.rate;
  return {
    amount: Number(result.amount),
    rate: rate.quality === 'UNAVAILABLE' ? '' : rate.rate,
    rateDate: rate.quality === 'UNAVAILABLE' ? '' : rate.rateDate,
    quality: rate.quality,
  };
};
export const convertCost: CostConverter = costConverter((amount, from, to, date) => fxService.convert(amount, from, to, date));
/** For many amounts: the rates of these days are read once per currency. */
export const convertCostsBetween = (firstDate: string, lastDate: string): CostConverter => costConverter(fxService.convertBetween(firstDate, lastDate));

/** An amount in the store currency, or null with the reason. Rates exist only for past days: a day still ahead uses today's. */
export async function inStoreCurrency(convert: CostConverter, amount: number, currency: string, storeCurrency: string, date: string, today: string): Promise<Pick<Charge, 'amount' | 'unavailableReason' | 'fx'>> {
  if (currency === storeCurrency) return { amount };
  const result = await convert(amount, currency, storeCurrency, date > today ? today : date);
  if ('unavailable' in result) return { amount: null, unavailableReason: `NO_FX_RATE:${currency}->${storeCurrency}` };
  return { amount: result.amount, fx: { from: currency, rate: result.rate, rateDate: result.rateDate, quality: result.quality } };
}
