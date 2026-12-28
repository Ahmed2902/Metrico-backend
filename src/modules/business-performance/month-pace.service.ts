import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { brainService, type BrainService } from '../business-knowledge/index.js';
import { operatingCostService, type OperatingCostService } from '../costs/index.js';
import { monthPace, PACE_CONFIG, type PaceDay } from './month-pace.js';
import { adCostFactor } from './money-statement.js';
import { moneyService, type MoneyService } from './money.service.js';

/** Month-to-date pace for the Home card and the Money line (AHM-295). Same daily Money statement as the Money screen, so the numbers agree. */
export class MonthPaceService {
  constructor(
    private readonly money: Pick<MoneyService, 'read' | 'resolveRange'> = moneyService,
    private readonly brain: Pick<BrainService, 'read'> = brainService,
    private readonly now: () => Date = () => new Date(),
    private readonly costs: Pick<OperatingCostService, 'expenseMonth'> = operatingCostService,
  ) {}

  async read(storeId: string, timeZone?: string) {
    const { store } = await this.money.resolveRange(storeId, { days: 1 });
    const tz = timeZone ?? store.ianaTimezone;
    const now = this.now();
    const today = storeDate(now, tz);
    const { instantFrom, instantTo } = dateWindow(today, today, tz);
    const todayLeft = (instantTo.getTime() - now.getTime()) / (instantTo.getTime() - instantFrom.getTime());
    const from = [`${today.slice(0, 7)}-01`, addDateDays(today, -PACE_CONFIG.weekdayHistoryDays)].sort()[0]!;
    const [statement, brainRead] = await Promise.all([this.money.read(storeId, { from, to: today, days: 30, groupBy: 'day', compare: false }), this.brain.read(storeId)]);
    if ((statement.dataQuality ?? []).some((q) => q.code === 'ORDERS_TRUNCATED')) throw new AppError('Too many orders to project the month in one read', 409, 'MONTH_PACE_TRUNCATED');
    // The statement has this block only while expenses are switched on.
    const expenses = statement.total?.expenses ? await this.costs.expenseMonth(storeId, today) : null;
    const days: PaceDay[] = (statement.buckets ?? []).map((b) => ({
      date: b.from,
      netRevenue: b.statement.revenue.netRevenue.amount,
      adSpend: b.statement.adSpend.amount,
      ...(b.statement.adVat ? { adVat: b.statement.adVat.amount } : {}),
      adSpendByChannel: Object.fromEntries(Object.entries(b.statement.adSpend.byChannel).map(([provider, line]) => [provider, line.amount])),
      contributionAfterAds: b.statement.contributionAfterAds.amount,
      fixedCosts: b.statement.fixedCosts.amount,
      oneOffExpenses: b.statement.oneOffExpenses.amount,
    }));
    const goals = (brainRead.sections as unknown as Record<string, { value: { monthlyRevenueTarget?: number | null; targetMarginPercent?: number | null } }>).GOALS?.value;
    // The channels still being read. A stopped channel already makes its days Unknown.
    const unreadAds = (statement.adChannels ?? []).flatMap((c) => (c.state === 'CURRENT' && c.knownThrough !== null ? [{ provider: c.provider, knownThrough: c.knownThrough }] : []));
    const adsKnownThrough = unreadAds.map((c) => c.knownThrough).sort()[0] ?? null;
    return {
      currency: statement.currency,
      /** Set when ad spend of a full day of this month is not read yet. */
      adSpendKnownThrough: adsKnownThrough !== null && adsKnownThrough < addDateDays(today, -1) ? adsKnownThrough : null,
      courier: { connected: statement.courier.mode !== 'NO_COURIER', note: statement.courier.mode === 'NO_COURIER' ? 'Sales are assumed at order creation.' : undefined },
      ...monthPace({ today, todayLeft, days, unreadAds, adCost: statement.total ? adCostFactor(statement.total) : 1, expenses, goals: { monthlyRevenueTarget: goals?.monthlyRevenueTarget ?? null, targetMarginPercent: goals?.targetMarginPercent ?? null } }),
    };
  }
}

export const monthPaceService = new MonthPaceService();
