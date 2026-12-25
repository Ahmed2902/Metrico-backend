import { fxService } from '../fx/index.js';
import type { Charge } from './operating-costs.js';

export type CostConverter = (amount: number, from: string, to: string, date: string) => Promise<{ amount: number; rate: string; rateDate: string; quality: string } | { unavailable: string }>;

export const convertCost: CostConverter = async (amount, from, to, date) => {
  const result = await fxService.convert(String(amount), from, to, date);
  if (result.status === 'UNAVAILABLE') return { unavailable: result.reason };
  const rate = result.rate;
  return {
    amount: Number(result.amount),
    rate: rate.quality === 'UNAVAILABLE' ? '' : rate.rate,
    rateDate: rate.quality === 'UNAVAILABLE' ? '' : rate.rateDate,
    quality: rate.quality,
  };
};

/** An amount in the store currency, or null with the reason. Rates exist only for past days: a day still ahead uses today's. */
export async function inStoreCurrency(convert: CostConverter, amount: number, currency: string, storeCurrency: string, date: string, today: string): Promise<Pick<Charge, 'amount' | 'unavailableReason' | 'fx'>> {
  if (currency === storeCurrency) return { amount };
  const result = await convert(amount, currency, storeCurrency, date > today ? today : date);
  if ('unavailable' in result) return { amount: null, unavailableReason: `NO_FX_RATE:${currency}->${storeCurrency}` };
  return { amount: result.amount, fx: { from: currency, rate: result.rate, rateDate: result.rateDate, quality: result.quality } };
}
