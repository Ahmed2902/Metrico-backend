import { logger } from '../../lib/logger.js';
import { addDateDays, nextDailySyncInstant } from '../../lib/store-dates.js';
import { FxRepository } from './fx.repository.js';
import {
  convertAmount,
  type FxConversion,
  type FxObservation,
  type ResolveFxOptions,
} from './fx-rates.js';

const API = 'https://api.frankfurter.dev/v2/rates';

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
   * never overwrites the earlier one. Pairs the source does not return are not stored (Unavailable).
   */
  async refresh(): Promise<{ inserted: number }> {
    const currencies = await this.repository.currenciesInUse();
    if (currencies.length < 2) return { inserted: 0 };
    const fetchedAt = this.now();
    const to = fetchedAt.toISOString().slice(0, 10);
    const from = addDateDays(to, -7);
    let inserted = 0;
    for (const base of currencies) {
      const quotes = currencies.filter((c) => c !== base);
      let rows: FrankfurterRow[];
      try {
        rows = await this.fetchRates(
          `${API}?base=${base}&quotes=${quotes.join(',')}&from=${from}&to=${to}`,
        );
      } catch (err) {
        logger.warn({ err, base }, 'FX refresh failed for base; existing rates left unchanged');
        continue;
      }
      const stored = await this.repository.latestVersions(base, [
        ...new Set(rows.map((r) => r.date)),
      ]);
      const latest = new Map(stored.map((s) => [`${s.quote}:${s.rateDate}`, s]));
      const fresh: FxObservation[] = [];
      for (const row of rows) {
        const quote = row.quote.toUpperCase();
        const rate = decimalString(row.rate);
        const existing = latest.get(`${quote}:${row.date}`);
        if (existing && Number(existing.rate) === Number(rate)) continue;
        fresh.push({
          base,
          quote,
          rateDate: row.date,
          rate,
          version: existing ? existing.version + 1 : 1,
          fetchedAt,
        });
      }
      inserted += await this.repository.insertObservations(fresh);
    }
    return { inserted };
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
