/**
 * The one shape every screen metric comes back in (AHM-315): the value, what it was in the previous period, the change,
 * whether up is good, a daily series for the range and the previous period aligned by day, and where it came from.
 *
 * This only serialises numbers the read models already worked out. It adds no new calculation. A metric that is not
 * known has a null value and the state UNKNOWN, never 0. A previous period with no data is null, never 0.
 */

export const METRIC_STATES = ['MEASURED', 'ESTIMATED', 'ASSUMED', 'COURIER_CONFIRMED', 'UNKNOWN'] as const;
export type MetricState = (typeof METRIC_STATES)[number];

export type MetricGoodWhen = 'up' | 'down';

export interface MetricChange {
  absolute: number;
  /** Null when the previous value is 0, so there is nothing to divide by. */
  percent: number | null;
}

export interface MetricSeriesPoint {
  /** `YYYY-MM-DD` store-local day of the current period. */
  date: string;
  value: number | null;
  /** Only when `value` is null because part of the day is missing: the part that is known. Absent when nothing is. */
  knownValue?: number;
}

/** One thing a figure waits for, in the codes of the profit and loss page. */
export interface MetricMissing {
  code: string;
  /** How many of it. Null when that is not known. */
  count: number | null;
  /** The page that fixes it. */
  fixPath: string | null;
}

export interface MetricSeries {
  current: MetricSeriesPoint[];
  /** The previous period of the same length, point i is the same offset into the period as `current[i]`. */
  previous: MetricSeriesPoint[];
}

export interface Metric {
  /** The number for the selected range. Null when it is not fully known. */
  value: number | null;
  /** What is known when `value` is null because only part of it is (the "at least" figure). Null when nothing is known or `value` is set. */
  knownValue: number | null;
  state: MetricState;
  /** The same metric for the previous period of the same length. Null when there was no data, never 0 for "no data". */
  previous: number | null;
  change: MetricChange | null;
  /** Which direction is good, so the screen colours the change correctly. Costs, returns and CPM are `down`. */
  goodWhen: MetricGoodWhen;
  series: MetricSeries | null;
  /** Percent (0 to 100) of a parent total, for example the share of net revenue. */
  share: number | null;
  /** Which connections fed it, for example SHOPIFY, META, BOSTA. */
  sources: string[];
  /** How complete the inputs are, for example 8 of 10 variants have a cost. */
  coverage: { known: number; total: number } | null;
  /** What the figure lacks. Absent when it lacks nothing. */
  missing?: MetricMissing[];
}

const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** Absolute and percent change. Null when either side is not known. */
export function metricChange(value: number | null, previous: number | null): MetricChange | null {
  if (value === null || previous === null) return null;
  const absolute = round(value - previous);
  return { absolute, percent: previous === 0 ? null : round((absolute / Math.abs(previous)) * 100) };
}

/** How a change reads: good, bad or flat. Flat when there is no change to colour (no previous value, or no movement). */
export function changeTone(metric: Pick<Metric, 'change' | 'goodWhen'>): 'good' | 'bad' | 'flat' {
  const change = metric.change;
  if (!change || change.absolute === 0) return 'flat';
  const up = change.absolute > 0;
  return up === (metric.goodWhen === 'up') ? 'good' : 'bad';
}

/**
 * Daily points of the current period and of the previous one, lined up by offset into the period. Both are given as
 * date to value; a day with no value in the map is a null point, not 0. When the previous period is not given the
 * previous points are all null so the two arrays keep the same length.
 */
export function alignSeries(input: {
  dates: string[];
  values: ReadonlyMap<string, number | null>;
  previousDates?: string[] | null;
  previousValues?: ReadonlyMap<string, number | null> | null;
  /** The known part of the days whose value is null. */
  known?: ReadonlyMap<string, number | null> | null;
  previousKnown?: ReadonlyMap<string, number | null> | null;
}): MetricSeries {
  const point = (date: string, value: number | null, known: number | null): MetricSeriesPoint => (value === null && known !== null ? { date, value, knownValue: known } : { date, value });
  const current = input.dates.map((date) => point(date, input.values.get(date) ?? null, input.known?.get(date) ?? null));
  const previous = input.dates.map((date, i) => {
    const previousDate = input.previousDates?.[i];
    return previousDate ? point(previousDate, input.previousValues?.get(previousDate) ?? null, input.previousKnown?.get(previousDate) ?? null) : { date, value: null };
  });
  return { current, previous };
}

export interface MetricInput {
  value: number | null;
  knownValue?: number | null;
  state?: MetricState;
  /** Pass null when the previous period had no data. */
  previous?: number | null;
  goodWhen: MetricGoodWhen;
  series?: MetricSeries | null;
  /** The parent total this is a part of, for the share. Ignored when either side is not known or the parent is 0. */
  shareOf?: number | null;
  sources?: string[];
  coverage?: { known: number; total: number } | null;
  missing?: MetricMissing[];
}

/** Build one metric. A null value is always UNKNOWN. */
export function buildMetric(input: MetricInput): Metric {
  const value = input.value;
  const previous = input.previous ?? null;
  const share = value !== null && input.shareOf != null && input.shareOf !== 0 ? round((value / input.shareOf) * 100) : null;
  return {
    value,
    knownValue: value === null ? (input.knownValue ?? null) : null,
    state: value === null ? 'UNKNOWN' : (input.state ?? 'MEASURED'),
    previous,
    change: metricChange(value, previous),
    goodWhen: input.goodWhen,
    series: input.series ?? null,
    share,
    sources: input.sources ?? [],
    coverage: input.coverage ?? null,
    ...(input.missing?.length ? { missing: input.missing } : {}),
  };
}

/** The gaps of several inputs as one list, each named once. */
export function unionMissing(...lists: Array<readonly MetricMissing[] | undefined>): MetricMissing[] {
  const seen = new Map<string, MetricMissing>();
  for (const item of lists.flatMap((list) => list ?? [])) if (!seen.has(`${item.code} ${item.fixPath}`)) seen.set(`${item.code} ${item.fixPath}`, item);
  return [...seen.values()];
}

/** Every `YYYY-MM-DD` from `from` to `to`, inclusive. */
export function dayKeys(from: string, to: string): string[] {
  const days: string[] = [];
  const cursor = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  while (cursor <= end) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

/**
 * The series of one metric from per-day aggregates. `pick` returns null for a day with nothing known, so that day is
 * a null point, not 0. A previous period with no days at all gives all-null previous points.
 */
export function dailyMetricSeries<T>(
  current: { dates: string[]; byDay: ReadonlyMap<string, T> },
  previous: { dates: string[]; byDay: ReadonlyMap<string, T> } | null,
  pick: (day: T) => number | null,
  /** The known part of a day `pick` gives null for. */
  pickKnown: (day: T) => number | null = () => null,
): MetricSeries {
  const values = (days: ReadonlyMap<string, T>, of = pick) =>
    new Map([...days.entries()].map(([date, day]) => [date, of(day)] as const));
  return alignSeries({
    dates: current.dates,
    values: values(current.byDay),
    previousDates: previous?.dates ?? null,
    previousValues: previous ? values(previous.byDay) : null,
    known: values(current.byDay, pickKnown),
    previousKnown: previous ? values(previous.byDay, pickKnown) : null,
  });
}
