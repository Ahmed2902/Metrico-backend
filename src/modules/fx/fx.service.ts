import { logger } from '../../lib/logger.js';
import { addDateDays, nextDailySyncInstant } from '../../lib/store-dates.js';
import { FxRepository } from './fx.repository.js';
import {
  convertAmount,
  resolveFxRate,
  type FxConversion,
  type FxObservation,
  type FxRateResult,
  type ResolveFxOptions,
} from './fx-rates.js';

const API = 'https://api.frankfurter.dev/v2/rates';

/** How far back rates are fetched for older ad spend, and how many days one request asks for. */
const MAX_HISTORY_DAYS = 800;
const HISTORY_STEP_DAYS = 180;

interface FrankfurterRow {
  date: string;
  base: string;
  quote: string;
  rate: number | string;
}

export type FetchRates = (url: string) => Promise<FrankfurterRow[]>;

const defaultFetch: FetchRates = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Frankfurter responded ${response.status}`);
  return (await response.json()) as FrankfurterRow[];
};

function decimalString(value: number | string): string {
  const text = String(value);
  return /e/i.test(text) ? Number(text).toFixed(18).replace(/0+$/, '').replace(/\.$/, '') : text;
}

export class FxService {
  constructor(
    private readonly repository: FxRepository,
    private readonly fetchRates: FetchRates = defaultFetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Fetches the last week of Frankfurter v2 blended rates for every currency pair in use.
   * A new date inserts version 1; a changed rate for a stored date inserts the next version and
   * never overwrites the earlier one. Older days that ad spend in another currency needs are fetched once. Pairs the source does not return are not stored (Unavailable).
   */
  async refresh(): Promise<{ inserted: number }> {
    const currencies = await this.repository.currenciesInUse();
    if (currencies.length < 2) return { inserted: 0 };
    const fetchedAt = this.now();
    const to = fetchedAt.toISOString().slice(0, 10);
    let inserted = 0;
    for (const base of currencies) {
      const quotes = currencies.filter((c) => c !== base);
      for (const range of [{ from: addDateDays(to, -7), to }, ...(await this.missingHistory(base, to))]) {
        try {
          inserted += await this.refreshRange(base, quotes, range, fetchedAt);
        } catch (err) {
          logger.warn({ err, base }, 'FX refresh failed for base; existing rates left unchanged');
          break;
        }
      }
    }
    return { inserted };
  }

  /** Ad spend is converted at the rate of the day it was spent, so an account in another currency needs the rates back to its first day. */
  private async missingHistory(base: string, today: string): Promise<Array<{ from: string; to: string }>> {
    const firstDay = await this.repository.firstForeignAdDay(base);
    if (firstDay === null) return [];
    // A week before it, because a weekend uses the last rate before it.
    const since = [addDateDays(firstDay, -7), addDateDays(today, -MAX_HISTORY_DAYS)].sort().at(-1)!;
    const known = (await this.repository.firstRateDay(base)) ?? today;
    const ranges = [];
    // A gap of a few days at the start is a weekend or a holiday, not history that is missing.
    for (let to = known; to > addDateDays(since, 5); to = addDateDays(to, -HISTORY_STEP_DAYS)) {
      const from = addDateDays(to, -HISTORY_STEP_DAYS);
      ranges.push({ from: from > since ? from : since, to });
    }
    return ranges;
  }

  private async refreshRange(base: string, quotes: string[], range: { from: string; to: string }, fetchedAt: Date): Promise<number> {
    const rows = await this.fetchRates(`${API}?base=${base}&quotes=${quotes.join(',')}&from=${range.from}&to=${range.to}`);
    const stored = await this.repository.latestVersions(base, [...new Set(rows.map((r) => r.date))]);
    const latest = new Map(stored.map((s) => [`${s.quote}:${s.rateDate}`, s]));
    const fresh: FxObservation[] = [];
    for (const row of rows) {
      const quote = row.quote.toUpperCase();
      const rate = decimalString(row.rate);
      const existing = latest.get(`${quote}:${row.date}`);
      if (existing && Number(existing.rate) === Number(rate)) continue;
      fresh.push({ base, quote, rateDate: row.date, rate, version: existing ? existing.version + 1 : 1, fetchedAt });
    }
    return this.repository.insertObservations(fresh);
  }

  /** The rate of each day of a range, read once. For amounts that are many per day, such as ad spend. */
  async ratesBetween(from: string, to: string, firstDate: string, lastDate: string): Promise<(date: string) => FxRateResult> {
    const observations = await this.repository.observationsFor(from.toUpperCase(), to.toUpperCase(), addDateDays(firstDate, -10), lastDate);
    const byDay = new Map<string, FxRateResult>();
    return (date) => {
      let rate = byDay.get(date);
      if (!rate) {
        const since = addDateDays(date, -10);
        rate = resolveFxRate(observations.filter((o) => o.rateDate >= since && o.rateDate <= date), from, to, date);
        byDay.set(date, rate);
      }
      return rate;
    };
  }

  /** Earliest upcoming store-local 03:00 across stores (rates are global; refresh is idempotent). */
  async nextRefreshAt(): Promise<Date> {
    const zones = await this.repository.storeTimezones();
    const now = this.now();
    const times = (zones.length ? zones : ['UTC']).map((z) => nextDailySyncInstant(now, z));
    return new Date(Math.min(...times.map((t) => t.getTime())));
  }

  async convert(
    amount: string | null,
    from: string,
    to: string,
    date: string,
    options: ResolveFxOptions = {},
  ): Promise<FxConversion> {
    const observations = await this.repository.observationsFor(
      from.toUpperCase(),
      to.toUpperCase(),
      addDateDays(date, -10),
      date,
    );
    return convertAmount(amount, from, to, date, observations, options);
  }

  /** The same as `convert` for many amounts on days of one range: the rates of a currency pair are read once. */
  convertBetween(firstDate: string, lastDate: string) {
    const pairs = new Map<string, Promise<FxObservation[]>>();
    return async (amount: string | null, from: string, to: string, date: string): Promise<FxConversion> => {
      if (date < firstDate || date > lastDate) return this.convert(amount, from, to, date);
      const pair = `${from}:${to}`.toUpperCase();
      let read = pairs.get(pair);
      if (!read) {
        read = this.repository.observationsFor(from.toUpperCase(), to.toUpperCase(), addDateDays(firstDate, -10), lastDate);
        pairs.set(pair, read);
      }
      const since = addDateDays(date, -10);
      return convertAmount(amount, from, to, date, (await read).filter((o) => o.rateDate >= since && o.rateDate <= date));
    };
  }
}

export const fxService = new FxService(new FxRepository());
