import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays } from '../../lib/store-dates.js';

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * What a merchant would have entered for the cash forecast: payout delays, the balance they do not want to go below, and two
 * balances, the newest from today. The amounts follow the prices of the store, so they read well in any currency.
 */
export async function seedDemoCash(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; now: Date; id: (key: string) => string; averagePrice: number }) {
  const { storeId, currencyCode, today, now, id, averagePrice } = input;
  await client.cashSettings.create({ data: { storeId, codPayoutDelayDays: 7, cardPayoutDelayDays: 3, lowCashLevel: round(averagePrice * 15), currencyCode } });
  await client.cashBalance.createMany({
    data: [
      { id: id('cash-balance:last-week'), storeId, amount: round(averagePrice * 36), currencyCode, asOfDate: addDateDays(today, -7), createdAt: new Date(now.getTime() - 7 * 86_400_000) },
      { id: id('cash-balance:today'), storeId, amount: round(averagePrice * 40), currencyCode, asOfDate: today, note: 'Bank and wallet', createdAt: now },
    ],
  });
}
