/**
 * cash_runs_low: the cash forecast goes below zero, or below the merchant's own level, soon enough to act on. Pure: the
 * forecast the merchant sees goes in, one draft comes out. The amount is cash that is missing on a day, not a loss.
 *
 * It stays silent when the balance is older than two weeks. A later week that is not known does not silence it: only the weeks
 * with a known balance are judged, and the finding says that the later ones are not known.
 */
import { addDateDays } from '../../lib/store-dates.js';
import { changeOf, moneyRange, type DecisionDraft, type RecommendationDraft } from '../intelligence/index.js';
import type { CashForecast } from './cash-forecast.service.js';
import { cashAmountText, cashDayText, unknownFrom } from './cash-forecast-texts.js';

export const CASH_RULE_VERSION = '1';
/** Weeks ahead the first short week may start. */
export const CASH_FINDING_WEEKS = 8;
export const CASH_BALANCE_MAX_AGE_DAYS = 14;

const round = (value: number) => Math.round(value * 100) / 100;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
type Suggestion = Pick<DecisionDraft, 'action' | 'change' | 'because'> & { text: string; evidence: Record<string, string | number> };

/** One step with its numbers: a supplier payment to move when one is due before the shortage, else ads to cut. */
function suggest(forecast: CashForecast, shortBy: number): Suggestion {
  const { currency, today, weeks, lowest, warning } = forecast;
  const limit = warning.state === 'BELOW_ZERO' ? 0 : forecast.settings.lowCashLevel!;
  const first = weeks.findIndex((w) => w.from === warning.week);
  const lowestAt = weeks.findIndex((w) => w.from === lowest!.week);
  const shortWeeks = weeks.filter((w) => w.closing !== null && w.closing < limit);
  const lastShort = shortWeeks[shortWeeks.length - 1]!;
  const money = (value: number) => cashAmountText(value, currency);

  // Only a payment due by the first short week helps every short week, and only when it moves past the last one.
  const payment = weeks
    .slice(0, first + 1)
    .flatMap((w) => w.stockPayments)
    .filter((p) => p.dueDate >= today)
    .sort((a, b) => b.amount - a.amount || a.dueDate.localeCompare(b.dueDate))[0];
  if (payment) {
    const supplier = payment.supplierName ?? 'your supplier';
    const rest = round(shortBy - payment.amount);
    return {
      action: 'HOLD',
      text: `Ask ${supplier} to take the ${money(payment.amount)} due ${cashDayText(payment.dueDate)} after ${cashDayText(lastShort.to)}. ${rest <= 0 ? `That covers the shortage${unknownFrom(weeks) === null ? '' : ' in the weeks that are known'}.` : `That leaves ${money(rest)} to find by ${cashDayText(weeks[lowestAt]!.to)}.`}`,
      change: null,
      because: [{ domain: 'STOCK', summary: `${money(payment.amount)} is due to ${supplier} on ${cashDayText(payment.dueDate)}.`, evidenceKeys: ['paymentAmount', 'paymentDueDate'] }],
      evidence: { paymentAmount: payment.amount, paymentDueDate: payment.dueDate },
    };
  }
  const until = weeks.slice(0, lowestAt + 1);
  const planned = round(until.reduce((sum, w) => sum + w.out.adSpend!, 0));
  if (planned > 0) {
    const cut = Math.min(planned, shortBy);
    const percent = Math.min(100, Math.ceil((cut / planned) * 100));
    const rest = round(shortBy - cut);
    return {
      action: 'CUT',
      text: `Cut ad spend by ${percent}% until ${cashDayText(weeks[lowestAt]!.to)}: ${money(cut)} of the ${money(planned)} planned. ${rest > 0 ? `That leaves ${money(rest)} to find. ` : ''}Fewer ads usually mean fewer sales, so cut the campaigns below break-even first.`,
      change: changeOf({ metric: `Ad spend until ${cashDayText(weeks[lowestAt]!.to)}`, from: planned, to: round(planned - cut), unit: 'CURRENCY', currency }),
      because: [{ domain: 'ADS', summary: `${money(planned)} of ad spend is expected until ${cashDayText(weeks[lowestAt]!.to)}.`, evidenceKeys: ['adSpendPlanned'] }],
      evidence: { adSpendPlanned: planned },
    };
  }
  return { action: 'HOLD', text: `Find ${money(shortBy)} by ${cashDayText(weeks[lowestAt]!.to)}, or move a cost past it.`, change: null, because: [], evidence: {} };
}

export function cashFindingDrafts(forecast: CashForecast): RecommendationDraft[] {
  const { warning, lowest, balance, currency, today, settings } = forecast;
  if ((warning.state !== 'BELOW_ZERO' && warning.state !== 'BELOW_LEVEL') || warning.week === null || warning.shortBy === null || lowest === null || balance === null) return [];
  if (balance.ageDays > CASH_BALANCE_MAX_AGE_DAYS || warning.week >= addDateDays(today, CASH_FINDING_WEEKS * 7)) return [];
  const { shortBy } = warning;
  const zero = warning.state === 'BELOW_ZERO';
  const suggestion = suggest(forecast, shortBy);
  // The first week can be shorter than seven days, so its own last day counts.
  const horizonDays = Math.max(1, daysBetween(today, forecast.weeks.find((w) => w.from === lowest.week)!.to));
  const unknown = unknownFrom(forecast.weeks);
  const limitations = [
    ...(unknown === null ? [] : [{ code: 'LATER_WEEKS_UNKNOWN', message: `Weeks from ${cashDayText(unknown)} on are not known, so cash can be short for longer, or by more.` }]),
    ...(forecast.courier.connected ? [] : [{ code: 'SALES_ASSUMED', message: 'No courier is connected, so every sale is assumed to be delivered and paid.' }]),
    ...(balance.ageDays > 0 ? [{ code: 'BALANCE_NOT_TODAY', message: `The balance was entered for ${cashDayText(balance.asOfDate)}. Enter today’s for a better forecast.` }] : []),
  ];
  return [
    {
      ruleId: 'cash_runs_low',
      ruleVersion: CASH_RULE_VERSION,
      category: 'COMMERCE_HEALTH',
      severity: zero ? 'HIGH' : 'MEDIUM',
      entityType: 'STORE',
      entityId: null,
      externalEntityId: null,
      title: zero ? 'Your cash is on its way below zero' : 'Your cash is on its way below your level',
      summary: warning.message,
      suggestedAction: suggestion.text,
      decision: {
        action: suggestion.action,
        // Its own target: a purchase or an ad cost here would be folded into another finding about the same thing.
        target: { type: 'CASH_BALANCE', id: null, name: 'Cash balance' },
        change: suggestion.change ?? null,
        moneyAtStake: moneyRange({
          low: shortBy,
          expected: shortBy,
          high: shortBy,
          currency,
          horizonDays,
          basis: `The lowest ${unknown === null ? 'expected balance' : 'balance that is known'}, ${cashAmountText(lowest.closing, currency)} in the week of ${cashDayText(lowest.week)}, against ${zero ? 'zero' : `your level of ${cashAmountText(settings.lowCashLevel!, currency)}`}. It is cash that is missing on that day, not a loss.`,
        }),
        because: [{ domain: 'MARGIN', summary: `The balance is expected to close at ${cashAmountText(lowest.closing, currency)} in the week of ${cashDayText(lowest.week)}.`, evidenceKeys: ['lowestBalance', 'lowestWeek', 'shortBy'] }, ...(suggestion.because ?? [])],
        blockedBy: [],
        reviewAfterDays: 7,
      },
      impactScore: zero ? 0.9 : 0.6,
      confidenceScore: forecast.courier.connected ? 0.8 : 0.65,
      urgencyScore: warning.week <= addDateDays(today, 14) ? 0.95 : zero ? 0.75 : 0.5,
      evidenceQuality: forecast.courier.connected ? 'HIGH' : 'MEDIUM',
      attributionPrecision: 'STORE',
      limitations,
      observationStart: new Date(`${balance.asOfDate}T00:00:00.000Z`),
      observationEnd: new Date(`${today}T23:59:59.999Z`),
      comparisonStart: null,
      comparisonEnd: null,
      evidence: {
        source: 'CASH_FORECAST',
        currency,
        shortBy,
        lowestBalance: lowest.closing,
        lowestWeek: lowest.week,
        firstShortWeek: warning.week,
        balanceEntered: balance.amount,
        balanceDate: balance.asOfDate,
        ...(zero ? {} : { lowCashLevel: settings.lowCashLevel! }),
        ...suggestion.evidence,
      },
    },
  ];
}
