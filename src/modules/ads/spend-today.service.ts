import { AppError } from '../../errors/app-error.js';
import { dateWindow, storeDate } from '../../lib/store-dates.js';
import { campaignsInStoreCurrency, unifiedAdvertisingListQuerySchema, unifiedPaidEntityService, type UnifiedPaidEntityService } from '../advertising/index.js';
import { AdsRepository } from './ads.repository.js';
import type { AdsProvider } from './ads-labels.js';
import { breakEvenService, type BreakEvenService } from './break-even.service.js';

const MAX_PAGES = 5;

export interface CampaignSpendToday {
  id: string;
  providerEntityId: string;
  name: string;
  provider: AdsProvider;
  /** Spent today as of the last sync, so it can only be higher by now. Store currency. */
  spend: number;
  /** The most one order may cost in ads before it loses money. */
  breakEvenCpa: number;
}
export interface SpendToday {
  date: string;
  currency: string;
  /** All campaigns, store currency. Null when none has synced today. */
  totalSpend: number | null;
  /** Campaigns with spend, a known break-even, and no order from Metrico's pixel or the platform. */
  withoutOrders: CampaignSpendToday[];
}

/** Today's campaigns that spend and bring no order (AHM-299), on the same break-even the ad decisions use (AHM-251). Reads stored data only. */
export class SpendTodayService {
  constructor(
    private readonly entities: Pick<UnifiedPaidEntityService, 'list'> = unifiedPaidEntityService,
    private readonly breakEven: Pick<BreakEvenService, 'forEntities'> = breakEvenService,
    private readonly repository: Pick<AdsRepository, 'storeSettings' | 'firstPartyResults'> = new AdsRepository(),
    private readonly convert: typeof campaignsInStoreCurrency = campaignsInStoreCurrency,
  ) {}

  async read(storeId: string, now = new Date()): Promise<SpendToday> {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const date = storeDate(now, store.ianaTimezone);
    const range = { from: date, to: date };
    const empty = { date, currency: store.currencyCode, totalSpend: null, withoutOrders: [] };
    const items: Awaited<ReturnType<UnifiedPaidEntityService['list']>>['items'] = [];
    try {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const result = await this.entities.list(storeId, 'CAMPAIGN', unifiedAdvertisingListQuerySchema.parse({ ...range, page, limit: 100 }), now);
        items.push(...result.items);
        if (page * 100 >= result.pagination.total) break;
      }
    } catch (error) {
      if (error instanceof AppError && error.code === 'PLAN_CHANNEL_SELECTION_REQUIRED') return empty;
      throw error;
    }
    const spending = (await this.convert(items, store.currencyCode, { current: range }, now)).filter((i) => i.currency === store.currencyCode && (i.current.spend ?? 0) > 0);
    if (spending.length === 0) return empty;
    const totalSpend = spending.reduce((sum, i) => sum + i.current.spend!, 0);
    const window = dateWindow(date, date, store.ianaTimezone);
    const evidence = await this.repository.firstPartyResults(storeId, window.instantFrom, window.instantTo, store.currencyCode);
    // Orders today that nothing could trace: "no order from ads" cannot be told from "not known", so nothing is claimed.
    if (evidence.totalOrders > 0 && evidence.ordersWithEvidence === 0) return { ...empty, totalSpend };
    const quiet = spending.filter((i) => !((i.current.providerConversions ?? 0) > 0));
    const results = await this.breakEven.forEntities(
      storeId,
      'CAMPAIGN',
      quiet.map((i) => ({ id: i.entity.id, providerEntityId: i.entity.providerEntityId, provider: i.entity.account.provider as AdsProvider, currency: i.currency, spend: i.current.spend, accountSpend: i.accountSpend?.current, providerRoas: i.current.providerRoas })),
      range,
    );
    const withoutOrders = quiet.flatMap((i): CampaignSpendToday[] => {
      const result = results.get(i.entity.id);
      const credited = (result?.attributed.orders ?? 0) + (result?.attributed.returnedOrders ?? 0);
      if (!result || result.breakEven.cpa === null || result.breakEven.cpa <= 0 || credited > 0) return [];
      return [{ id: i.entity.id, providerEntityId: i.entity.providerEntityId, name: i.entity.name, provider: i.entity.account.provider as AdsProvider, spend: i.current.spend!, breakEvenCpa: result.breakEven.cpa }];
    });
    return { date, currency: store.currencyCode, totalSpend, withoutOrders };
  }
}
export const spendTodayService = new SpendTodayService();
