import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { CashSettingsInput } from './cash-settings.schema.js';

const num = (value: { toString(): string }) => Number(value.toString());

/** The most balances one list answers, newest first. */
export const CASH_BALANCE_LIST_LIMIT = 200;

const BALANCE_SELECT = { id: true, amount: true, currencyCode: true, asOfDate: true, note: true, createdAt: true } satisfies Prisma.CashBalanceSelect;
const toBalance = (row: Prisma.CashBalanceGetPayload<{ select: typeof BALANCE_SELECT }>) => ({ ...row, amount: num(row.amount) });
export type CashBalanceRow = ReturnType<typeof toBalance>;

/** The merchant's cash settings and the balances they entered. Every read and write is scoped by the store. */
export class CashSettingsRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  async settings(storeId: string) {
    const row = await prisma.cashSettings.findUnique({ where: { storeId }, select: { codPayoutDelayDays: true, cardPayoutDelayDays: true, lowCashLevel: true, currencyCode: true } });
    return row && { ...row, lowCashLevel: row.lowCashLevel === null ? null : num(row.lowCashLevel) };
  }

  /** Writes only the settings that were sent. The currency is that of the saved low cash level, so it moves only with it. */
  async saveSettings(storeId: string, userId: string | null, currencyCode: string, input: CashSettingsInput): Promise<void> {
    const data: { codPayoutDelayDays?: number | null; cardPayoutDelayDays?: number | null; lowCashLevel?: number | null; currencyCode?: string; updatedByUserId: string | null } = { updatedByUserId: userId };
    if (input.codPayoutDelayDays !== undefined) data.codPayoutDelayDays = input.codPayoutDelayDays;
    if (input.cardPayoutDelayDays !== undefined) data.cardPayoutDelayDays = input.cardPayoutDelayDays;
    if (input.lowCashLevel !== undefined) Object.assign(data, { lowCashLevel: input.lowCashLevel, currencyCode });
    await prisma.cashSettings.upsert({ where: { storeId }, create: { storeId, ...data, currencyCode }, update: data });
  }

  /** Newest first: the latest date, then the latest saved. The first one is the balance the forecast uses. */
  async balances(storeId: string, take = CASH_BALANCE_LIST_LIMIT): Promise<CashBalanceRow[]> {
    const rows = await prisma.cashBalance.findMany({ where: { storeId }, orderBy: [{ asOfDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take, select: BALANCE_SELECT });
    return rows.map(toBalance);
  }

  /** Adds a balance. Nothing ever changes or removes one: a correction is a new balance for the same day. */
  async addBalance(storeId: string, userId: string | null, input: { amount: number; currencyCode: string; asOfDate: string; note: string | null }): Promise<CashBalanceRow> {
    return toBalance(await prisma.cashBalance.create({ data: { storeId, createdByUserId: userId, ...input }, select: BALANCE_SELECT }));
  }
}
