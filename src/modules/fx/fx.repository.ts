import { Prisma } from '../../generated/prisma/client.js';

import { prisma } from '../../lib/prisma.js';
import { FX_SOURCE, type FxObservation } from './fx-rates.js';

export interface FxStoredRow {
  base: string;
  quote: string;
  rateDate: string;
  rate: string;
  version: number;
}

export class FxRepository {
  /** Currencies in use: store reporting currencies and connected ad account currencies. */
  async currenciesInUse(): Promise<string[]> {
    const [stores, accounts] = await Promise.all([
      prisma.store.findMany({ distinct: ['currencyCode'], select: { currencyCode: true } }),
      prisma.advertisingAccount.findMany({
        where: { currency: { not: null } },
        distinct: ['currency'],
        select: { currency: true },
      }),
    ]);
    const all = new Set<string>();
    for (const s of stores) all.add(s.currencyCode.toUpperCase());
    for (const a of accounts) if (a.currency) all.add(a.currency.toUpperCase());
    return [...all];
  }

  /** The first day an ad account spent in this currency, for a store with another one. Null: none did. */
  async firstForeignAdDay(currency: string): Promise<string | null> {
    const first = await prisma.advertisingDailyMetric.findFirst({
      where: { currency, account: { store: { currencyCode: { not: currency } } } },
      orderBy: { date: 'asc' },
      select: { date: true },
    });
    return first ? first.date.toISOString().slice(0, 10) : null;
  }

  async firstRateDay(base: string): Promise<string | null> {
    const first = await prisma.fxRate.aggregate({ where: { source: FX_SOURCE, base }, _min: { rateDate: true } });
    return first._min.rateDate?.toISOString().slice(0, 10) ?? null;
  }

  async storeTimezones(): Promise<string[]> {
    const rows = await prisma.store.findMany({
      distinct: ['ianaTimezone'],
      select: { ianaTimezone: true },
    });
    return rows.map((r) => r.ianaTimezone);
  }

  /** Newest stored version for each quote/date of a base. */
  async latestVersions(base: string, dates: string[]): Promise<FxStoredRow[]> {
    const rows = await prisma.fxRate.findMany({
      where: { source: FX_SOURCE, base, rateDate: { in: dates.map((d) => new Date(d)) } },
      orderBy: { version: 'desc' },
    });
    const seen = new Set<string>();
    const out: FxStoredRow[] = [];
    for (const r of rows) {
      const date = r.rateDate.toISOString().slice(0, 10);
      const key = `${r.quote}:${date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        base: r.base,
        quote: r.quote,
        rateDate: date,
        rate: r.rate.toString(),
        version: r.version,
      });
    }
    return out;
  }

  /** Idempotent: the unique source/pair/date/version key makes a repeat insert a no-op. */
  async insertObservations(rows: FxObservation[]): Promise<number> {
    if (rows.length === 0) return 0;
    const result = await prisma.fxRate.createMany({
      data: rows.map((r) => ({
        source: FX_SOURCE,
        base: r.base,
        quote: r.quote,
        rateDate: new Date(r.rateDate),
        rate: new Prisma.Decimal(r.rate),
        version: r.version,
        publishedAt: r.publishedAt ?? null,
        fetchedAt: r.fetchedAt,
      })),
      skipDuplicates: true,
    });
    return result.count;
  }

  /** All versions, so callers can reproduce a past calculation with `asOf`. */
  async observationsFor(base: string, quote: string, from: string, to: string) {
    const rows = await prisma.fxRate.findMany({
      where: {
        source: FX_SOURCE,
        base,
        quote,
        rateDate: { gte: new Date(from), lte: new Date(to) },
      },
    });
    return rows.map((r): FxObservation => ({
      base: r.base,
      quote: r.quote,
      rateDate: r.rateDate.toISOString().slice(0, 10),
      rate: r.rate.toString(),
      version: r.version,
      fetchedAt: r.fetchedAt,
      publishedAt: r.publishedAt,
    }));
  }
}
