import { AppError } from '../../errors/app-error.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { unifiedAdvertisingScopeService, type UnifiedAdvertisingScopeService } from '../advertising/index.js';
import { brainService, type BrainService } from '../business-knowledge/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { AD_FUNDS_CONFIG, adFundsDrafts, evaluateAdFunds, type AdFundsAccount } from './ad-funds.js';
import type { AdsProvider } from './ads-labels.js';
import { AdsRepository } from './ads.repository.js';

const RANK: Record<AdFundsAccount['status'], number> = { REACHED: 0, LOW: 1, OK: 2, NO_RECENT_SPEND: 3, UNKNOWN: 4 };

/** How long each ad account can keep spending. Reads what the last sync stored; it never calls an ad platform and never changes a limit. */
export class AdFundsService {
  constructor(
    private readonly repository: Pick<AdsRepository, 'storeSettings' | 'accountFunds'> = new AdsRepository(),
    private readonly scope: Pick<UnifiedAdvertisingScopeService, 'resolve'> = unifiedAdvertisingScopeService,
    private readonly brain: Pick<BrainService, 'read'> = brainService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, now = this.now()) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const goals = ((await this.brain.read(storeId)).sections as unknown as Record<string, { value?: { adFundsWarningDays?: number | null } }>).GOALS?.value;
    const warningDays = goals?.adFundsWarningDays ?? AD_FUNDS_CONFIG.defaultWarningDays;
    const to = addDateDays(storeDate(now, store.ianaTimezone), -1);
    const from = addDateDays(to, -(AD_FUNDS_CONFIG.spendWindowDays - 1));
    const base = { warningDays, warningDaysIsDefault: goals?.adFundsWarningDays == null, spendWindow: { from, to } };
    let scoped;
    try {
      scoped = await this.scope.resolve({ storeId, provider: 'ALL' });
    } catch (error) {
      if (error instanceof AppError && error.code === 'PLAN_CHANNEL_SELECTION_REQUIRED') return { ...base, state: 'BLOCKED' as const, accounts: [] as AdFundsAccount[] };
      throw error;
    }
    if (scoped.accounts.length === 0) return { ...base, state: 'NO_AD_ACCOUNT' as const, accounts: [] as AdFundsAccount[] };
    const rows = await this.repository.accountFunds(storeId, scoped.accounts.map((a) => a.id), new Date(`${from}T00:00:00.000Z`), new Date(`${to}T00:00:00.000Z`));
    const accounts = rows
      .map((row) => evaluateAdFunds({ ...row, provider: row.provider as AdsProvider }, warningDays, now))
      .sort((a, b) => RANK[a.status] - RANK[b.status] || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.name.localeCompare(b.name));
    return { ...base, state: 'OK' as const, accounts };
  }
}
export const adFundsService = new AdFundsService();

export function createAdFundsFindingSource(service: Pick<AdFundsService, 'read'> = adFundsService): FindingDraftSource {
  return async (storeId, now) => {
    const funds = await service.read(storeId, now);
    return adFundsDrafts(funds.accounts, funds.warningDays, now);
  };
}
export const adFundsFindingSource = createAdFundsFindingSource();
