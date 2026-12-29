import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { costService, type CostService } from './cost.service.js';
import { minorDigits, type Charge } from './operating-costs.js';
import { StockLossRepository, type StockLossRow } from './stock-loss.repository.js';
import type { StockLossCreateInput } from './stock-loss.schema.js';

/** The group its costs are in, in the profit and loss. It is no group of the merchant, so it has no id in the database. */
export const STOCK_LOSS_GROUP = { id: 'STOCK_LOSS', name: 'Lost or damaged stock' } as const;

/**
 * Stock that was lost or damaged in the store (docs/STOCK_LOSSES.md). The pieces were paid for when they were bought, so it is a cost of
 * its day and never a payment. Goods that a customer sent back are counted in Returns, not here.
 */
export class StockLossService {
  constructor(
    private readonly repository: Pick<StockLossRepository, 'storeInfo' | 'variant' | 'between' | 'find' | 'findByRequest' | 'create' | 'remove'> = new StockLossRepository(),
    private readonly costs: Pick<CostService, 'unitCostsAt'> = costService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return { currency: store.currencyCode, timeZone: store.ianaTimezone, today: storeDate(this.now(), store.ianaTimezone) };
  }

  /** What one piece of each product cost at the end of a day. Not in the map: not known. */
  private async costOn(storeId: string, timeZone: string, date: string, variants: ReadonlyArray<{ variantId: string; productId: string }>): Promise<Map<string, number>> {
    const unique = [...new Map(variants.map((v) => [v.variantId, { variantId: v.variantId, productId: v.productId }])).values()];
    const costs = await this.costs.unitCostsAt(storeId, unique, dateWindow(date, date, timeZone).instantTo);
    return new Map([...costs].flatMap(([id, cost]): Array<[string, number]> => (cost.unitCost === null ? [] : [[id, cost.unitCost]])));
  }

  private async valued(storeId: string, rows: readonly StockLossRow[], { currency, timeZone }: { currency: string; timeZone: string }) {
    const unit = 10 ** minorDigits(currency);
    const byDay = new Map<string, StockLossRow[]>();
    for (const row of rows) if (!row.costTyped) byDay.set(row.date, [...(byDay.get(row.date) ?? []), row]);
    const costs = new Map(await Promise.all([...byDay].map(async ([date, on]) => [date, await this.costOn(storeId, timeZone, date, on)] as const)));
    return rows.map(({ voidedAt: _voidedAt, currencyCode: _currencyCode, ...row }) => {
      // A product cost that is gone since then: what it was when the loss was entered.
      const unitCost = row.costTyped ? row.unitCost : (costs.get(row.date)?.get(row.variantId) ?? row.unitCost);
      return { ...row, unitCost, amount: Math.round(row.units * unitCost * unit) / unit };
    });
  }

  async list(storeId: string, range: { from?: string; to?: string; days: number }) {
    const store = await this.store(storeId);
    const to = range.to ?? store.today;
    const from = range.from ?? addDateDays(store.today, -(range.days - 1));
    const losses = await this.valued(storeId, await this.repository.between(storeId, from, to), store);
    const unit = 10 ** minorDigits(store.currency);
    return { range: { from, to }, currency: store.currency, total: Math.round(losses.reduce((sum, l) => sum + l.amount, 0) * unit) / unit, units: losses.reduce((sum, l) => sum + l.units, 0), losses };
  }

  async create(storeId: string, userId: string | null, input: StockLossCreateInput) {
    const store = await this.store(storeId);
    if (input.date > store.today) throw new AppError('The date must not be in the future', 400, 'STOCK_LOSS_DATE_IN_FUTURE');
    const variant = await this.repository.variant(storeId, input.variantId);
    if (!variant) throw new AppError('That product is not in this store', 404, 'VARIANT_NOT_FOUND');
    const { unitCost: typed, ...rest } = input;
    const unitCost = typed ?? (await this.costOn(storeId, store.timeZone, input.date, [{ variantId: variant.id, productId: variant.productId }])).get(variant.id);
    if (unitCost === undefined) throw new AppError('What this product cost is not known. Enter the cost of one piece', 409, 'STOCK_LOSS_NEEDS_COST');
    const row = await this.repository.create(storeId, userId, { ...rest, unitCost, costTyped: typed != null, currencyCode: store.currency });
    return (await this.valued(storeId, [row], store))[0]!;
  }

  /** Takes it out of every total. The row stays as history. */
  async remove(storeId: string, userId: string | null, id: string) {
    const row = await this.repository.find(storeId, id);
    if (!row || row.voidedAt) throw new AppError('That entry was not found', 404, 'STOCK_LOSS_NOT_FOUND');
    await this.repository.remove(storeId, id, userId, this.now());
    return { id };
  }

  /** The losses of a period as costs of their days, for the profit. */
  async charges(storeId: string, range: { from: string; to: string }): Promise<Charge[]> {
    const rows = await this.repository.between(storeId, range.from, range.to);
    if (rows.length === 0) return [];
    return (await this.valued(storeId, rows, await this.store(storeId))).map((loss) => ({
      kind: 'ONE_OFF', id: loss.id, name: `${loss.units} × ${loss.title}, ${loss.reason === 'LOST' ? 'lost' : 'damaged'}`, category: 'STOCK_LOSS', notes: loss.notes, when: loss.date, amount: loss.amount,
      covers: { from: loss.date, to: loss.date }, group: STOCK_LOSS_GROUP, department: null,
    }));
  }
}

export const stockLossService = new StockLossService();
