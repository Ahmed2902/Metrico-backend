import { asNumber } from '../tiktok.utils.js';

/** TikTok rounds its return on ad spend to two decimals, so the value it implies is this far off at most, per unit spent. */
const ROAS_ROUNDING = 0.005;
const CENT = 0.01;

/**
 * The sales value of a report row, in the ad account's currency. TikTok sends it as `total_complete_payment_rate`, a name that says
 * "rate", so it counts as money only when TikTok's own return on ad spend times the spend of the same row gives the same amount.
 * Anything else, also a sale on a day without spend, stays null: Unknown, never a guess.
 */
export function completePaymentValue(metrics: Record<string, unknown>): number | null {
  const value = asNumber(metrics.total_complete_payment_rate);
  const roas = asNumber(metrics.complete_payment_roas);
  const spend = asNumber(metrics.spend);
  if (value === null || roas === null || spend === null || value < 0 || roas < 0 || spend < 0) return null;
  if (roas === 0 || spend === 0) return value === 0 && roas === 0 ? 0 : null;
  return Math.abs(value - roas * spend) <= spend * ROAS_ROUNDING + CENT ? value : null;
}
