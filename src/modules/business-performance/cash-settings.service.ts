import { AppError } from '../../errors/app-error.js';
import { storeDate } from '../../lib/store-dates.js';
import { convertPurchaseAmount, type PurchaseConverter } from '../inventory/index.js';
import { CashSettingsRepository, type CashBalanceRow } from './cash-settings.repository.js';
import type { CashBalanceInput, CashSettingsInput } from './cash-settings.schema.js';

export interface CashSettingsValue {
  codPayoutDelayDays: number | null;
  cardPayoutDelayDays: number | null;
  lowCashLevel: number | null;
}

const round = (value: number) => Math.round(value * 100) / 100;

/** The cash settings and bank balances the merchant enters for the cash forecast. Metrico-owned: no bank or provider is read. */
export class CashSettingsService {
  constructor(
    private readonly repository: Pick<CashSettingsRepository, 'storeInfo' | 'settings' | 'saveSettings' | 'balances' | 'addBalance'> = new CashSettingsRepository(),
    private readonly convert: PurchaseConverter = convertPurchaseAmount,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return { currency: store.currencyCode, today: storeDate(this.now(), store.ianaTimezone) };
  }

  /** The settings, with the low cash level in the store currency. Saved in another one and no rate for it: null, never the old number. */
  async settings(storeId: string): Promise<CashSettingsValue> {
    const { currency, today } = await this.store(storeId);
    const row = await this.repository.settings(storeId);
    if (!row) return { codPayoutDelayDays: null, cardPayoutDelayDays: null, lowCashLevel: null };
    const level = row.lowCashLevel === null ? null : await this.convert(row.lowCashLevel, row.currencyCode, currency, today);
    return { codPayoutDelayDays: row.codPayoutDelayDays, cardPayoutDelayDays: row.cardPayoutDelayDays, lowCashLevel: level === null ? null : round(level) };
  }

  async saveSettings(storeId: string, userId: string | null, input: CashSettingsInput): Promise<CashSettingsValue> {
    const { currency } = await this.store(storeId);
    if (Object.keys(input).length > 0) await this.repository.saveSettings(storeId, userId, currency, input);
    return this.settings(storeId);
  }

  private async view(row: CashBalanceRow, currency: string) {
    const amount = row.currencyCode === currency ? row.amount : await this.convert(row.amount, row.currencyCode, currency, row.asOfDate);
    return { id: row.id, amount: amount === null ? null : round(amount), asOfDate: row.asOfDate, note: row.note, createdAt: row.createdAt.toISOString() };
  }

  /** Every balance entered, newest first. One saved in a currency that can no longer be converted has a null amount. */
  async balances(storeId: string) {
    const { currency } = await this.store(storeId);
    const rows = await this.repository.balances(storeId);
    return { currency, items: await Promise.all(rows.map((row) => this.view(row, currency))) };
  }

  async addBalance(storeId: string, userId: string | null, input: CashBalanceInput) {
    const { currency, today } = await this.store(storeId);
    if (input.asOfDate > today) throw new AppError(`The balance date cannot be after today (${today})`, 400, 'CASH_BALANCE_DATE_IN_FUTURE');
    return this.view(await this.repository.addBalance(storeId, userId, { ...input, currencyCode: currency }), currency);
  }

  /** The balance the forecast starts from. `amount` is null when it was saved in a currency there is no rate for. */
  async current(storeId: string): Promise<{ amount: number | null; asOfDate: string; currency: string } | null> {
    const { currency } = await this.store(storeId);
    const [row] = await this.repository.balances(storeId, 1);
    if (!row) return null;
    const { amount } = await this.view(row, currency);
    return { amount, asOfDate: row.asOfDate, currency: row.currencyCode };
  }
}

export const cashSettingsService = new CashSettingsService();
