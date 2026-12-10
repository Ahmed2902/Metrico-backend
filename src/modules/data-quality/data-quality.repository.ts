import { prisma } from '../../lib/prisma.js';

const DAY = 86_400_000;

export class DataQualityRepository {
  async store(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true, currencyCode: true } });
  }

  /** Ad account currencies that differ from the store currency and have no exchange rate stored in the last 14 days. */
  async currenciesWithoutRate(storeId: string, storeCurrency: string, now: Date): Promise<string[]> {
    const accounts = await prisma.advertisingAccount.findMany({
      where: { storeId, currency: { not: null } },
      distinct: ['currency'],
      select: { currency: true },
    });
    const foreign = accounts.map((a) => a.currency!.toUpperCase()).filter((c) => c !== storeCurrency.toUpperCase());
    const missing: string[] = [];
    for (const currency of foreign) {
      const count = await prisma.fxRate.count({
        where: {
          rateDate: { gte: new Date(now.getTime() - 14 * DAY) },
          OR: [
            { base: currency, quote: storeCurrency.toUpperCase() },
            { base: storeCurrency.toUpperCase(), quote: currency },
          ],
        },
      });
      if (count === 0) missing.push(currency);
    }
    return missing.sort();
  }
}
