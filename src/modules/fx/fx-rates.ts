/**
 * Versioned FX reference-rate resolution and conversion (AHM-30, FX-01..FX-06).
 * Pure logic: ingestion and persistence plug in around these functions.
 * Source: Frankfurter v2 daily blended reference rates.
 */

export const FX_SOURCE = 'frankfurter-v2';

/**
 * Rate rules: a missing day carries the latest preceding published rate with a visible flag (FX-03),
 * corrections add a higher version and keep older ones (FX-04), and rates stay full-precision decimal
 * strings, rounded only for display (FX-05).
 */
export type FxQuality = 'FRESH' | 'STALE_CARRIED_FORWARD' | 'UNAVAILABLE';

export interface FxObservation {
  base: string;
  quote: string;
  /** Provider observation date (YYYY-MM-DD). Never rewritten on carry-forward. */
  rateDate: string;
  /** Decimal string, kept at full precision. */
  rate: string;
  /** Corrections create a new, higher version; older versions are kept. */
  version: number;
  fetchedAt: Date;
  publishedAt?: Date | null;
}

export type FxRateResult =
  | {
      quality: 'FRESH' | 'STALE_CARRIED_FORWARD';
      rate: string;
      base: string;
      quote: string;
      rateDate: string;
      version: number;
    }
  | { quality: 'UNAVAILABLE'; base: string; quote: string; reason: string };

export interface ResolveFxOptions {
  /** Public holidays (YYYY-MM-DD) on which the provider does not publish. */
  nonPublicationDates?: ReadonlySet<string>;
  /** Reproduce a past calculation: ignore versions fetched after this time. */
  asOf?: Date;
}

/** Idempotency key: the same source observation/pair/version is stored once. */
export function fxObservationKey(
  o: Pick<FxObservation, 'base' | 'quote' | 'rateDate' | 'version'>,
): string {
  return [FX_SOURCE, o.base, o.quote, o.rateDate, o.version].join(':');
}

function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

function latestVersion(rows: FxObservation[]): FxObservation | undefined {
  return rows.reduce<FxObservation | undefined>(
    (best, row) => (!best || row.version > best.version ? row : best),
    undefined,
  );
}

export function resolveFxRate(
  observations: readonly FxObservation[],
  baseInput: string,
  quoteInput: string,
  date: string,
  options: ResolveFxOptions = {},
): FxRateResult {
  const base = baseInput.toUpperCase();
  const quote = quoteInput.toUpperCase();
  if (base === quote) {
    return { quality: 'FRESH', rate: '1', base, quote, rateDate: date, version: 0 };
  }

  const pair = observations.filter(
    (o) =>
      o.base === base &&
      o.quote === quote &&
      (!options.asOf || o.fetchedAt.getTime() <= options.asOf.getTime()),
  );
  const unavailable = (reason: string): FxRateResult => ({
    quality: 'UNAVAILABLE',
    base,
    quote,
    reason,
  });
  if (pair.length === 0) return unavailable('NO_RATE_FOR_PAIR');

  const exact = latestVersion(pair.filter((o) => o.rateDate === date));
  if (exact) {
    return {
      quality: 'FRESH',
      rate: exact.rate,
      base,
      quote,
      rateDate: exact.rateDate,
      version: exact.version,
    };
  }

  const nonPublicationDay = isWeekend(date) || options.nonPublicationDates?.has(date) === true;
  if (!nonPublicationDay) return unavailable('MISSING_WEEKDAY_RATE');

  const earlierDates = pair.map((o) => o.rateDate).filter((d) => d < date);
  if (earlierDates.length === 0) return unavailable('NO_EARLIER_RATE');
  const lastDate = earlierDates.reduce((a, b) => (a > b ? a : b));
  const carried = latestVersion(pair.filter((o) => o.rateDate === lastDate))!;
  return {
    quality: 'STALE_CARRIED_FORWARD',
    rate: carried.rate,
    base,
    quote,
    rateDate: carried.rateDate,
    version: carried.version,
  };
}

const SCALE = 18;

function toScaled(value: string): bigint {
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  const scaled = BigInt(whole + fraction.padEnd(SCALE, '0').slice(0, SCALE));
  return negative ? -scaled : scaled;
}

function fromScaled(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(SCALE + 1, '0');
  const whole = digits.slice(0, -SCALE);
  const fraction = digits.slice(-SCALE).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** amount x rate at full precision (no rounding; display rounding is separate). */
export function multiplyDecimal(amount: string, rate: string): string {
  return fromScaled((toScaled(amount) * toScaled(rate)) / 10n ** BigInt(SCALE));
}

export type FxConversion =
  | { status: 'AVAILABLE'; amount: string; currency: string; rate: FxRateResult }
  | { status: 'UNAVAILABLE'; reason: string; rate: FxRateResult };

export function convertAmount(
  amount: string | null,
  from: string,
  to: string,
  date: string,
  observations: readonly FxObservation[],
  options: ResolveFxOptions = {},
): FxConversion {
  const rate = resolveFxRate(observations, from, to, date, options);
  if (rate.quality === 'UNAVAILABLE') return { status: 'UNAVAILABLE', reason: rate.reason, rate };
  if (amount === null) return { status: 'UNAVAILABLE', reason: 'AMOUNT_UNKNOWN', rate };
  return {
    status: 'AVAILABLE',
    amount: multiplyDecimal(amount, rate.rate),
    currency: rate.quote,
    rate,
  };
}

export interface MoneyItem {
  amount: string | null;
  currency: string;
  date: string;
}

/**
 * Total in one currency. Mixed currencies are only combined through a valid
 * rate; if any item lacks one the whole total is unavailable, never partial.
 */
export function sumInCurrency(
  items: readonly MoneyItem[],
  target: string,
  observations: readonly FxObservation[],
  options: ResolveFxOptions = {},
): { status: 'AVAILABLE'; amount: string } | { status: 'UNAVAILABLE'; reason: string } {
  let total = 0n;
  for (const item of items) {
    const converted = convertAmount(
      item.amount,
      item.currency,
      target,
      item.date,
      observations,
      options,
    );
    if (converted.status === 'UNAVAILABLE') return converted;
    total += toScaled(converted.amount);
  }
  return { status: 'AVAILABLE', amount: fromScaled(total) };
}
