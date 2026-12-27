import { addDateDays, dateWindow, storeDate, type CompareWith } from '../../lib/store-dates.js';
import { unifiedAdvertisingRangeQuerySchema, unifiedAdvertisingService, type UnifiedAdvertisingService } from '../advertising/index.js';
import { analyticsRangeQuerySchema, compareWithSchema } from '../analytics-core/index.js';
import { brainService, type BrainService } from '../business-knowledge/index.js';
import { returnsService, rightNowService, type ReturnsService, type RightNowService } from '../shipments/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { onRoadCash } from './health-score.service.js';
import { monthPaceService, type MonthPaceService } from './month-pace.service.js';
import { moneyService, type MoneyService } from './money.service.js';
import { cumulative, marginWarning, platformClaim, profitBreakdown, roasSeries, salesWithVat, type RtoCash } from './overview.js';

export const overviewQuerySchema = analyticsRangeQuerySchema.and(compareWithSchema);
const RTO_CITIES = 5;

/** Everything the Business Overview needs beyond the Money statement, in one read (Analify parity). Cards that cannot be built say why; none is filled with a guess. */
export class BusinessOverviewService {
  constructor(
    private readonly money: Pick<MoneyService, 'read'> = moneyService,
    private readonly brain: Pick<BrainService, 'read'> = brainService,
    private readonly repository: Pick<BusinessPerformanceRepository, 'courierClosedDaily'> = new BusinessPerformanceRepository(),
    private readonly returns: Pick<ReturnsService, 'read'> = returnsService,
    private readonly rightNow: Pick<RightNowService, 'read'> = rightNowService,
    private readonly pace: Pick<MonthPaceService, 'read'> = monthPaceService,
    private readonly advertising: Pick<UnifiedAdvertisingService, 'read'> = unifiedAdvertisingService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, query: { from?: string; to?: string; days: number; compareWith?: CompareWith | undefined }) {
    const statement = await this.money.read(storeId, { ...query, groupBy: 'day', compare: true });
    const tz = statement.range.timezone;
    const { from, to } = statement.range;
    const window = dateWindow(from, to, tz);
    const today = storeDate(this.now(), tz);
    const monthStart = `${today.slice(0, 7)}-01`;
    const courierConnected = statement.courier.connected;

    const [brainRead, closed, board, returnsRead, pace, monthStatement, claims] = await Promise.all([
      this.brain.read(storeId),
      courierConnected ? this.repository.courierClosedDaily(storeId, window.instantFrom, window.instantTo).catch(() => null) : Promise.resolve([]),
      courierConnected ? this.rightNow.read(storeId).catch(() => null) : Promise.resolve(null),
      courierConnected ? this.returns.read(storeId, { days: query.days, from: query.from, to: query.to }).catch(() => null) : Promise.resolve(null),
      this.pace.read(storeId).catch(() => null),
      this.money.read(storeId, { from: monthStart, to: today, days: 31, groupBy: 'day', compare: false }).catch(() => null),
      this.advertising.read(storeId, unifiedAdvertisingRangeQuerySchema.parse({ from, to, days: query.days })).catch(() => null),
    ]);

    const goals = (brainRead.sections as unknown as Record<string, { value: { targetMarginPercent?: number | null } }>).GOALS?.value;

    // RTO exposure: cash on delivery of parcels that came back, per day they closed. Parcels in another currency are left out.
    const returned = (closed ?? []).filter((r) => r.status === 'RETURNED' && (r.currencyCode === null || r.currencyCode === statement.currency));
    const byDay = new Map<string, { amount: number; missing: number }>();
    for (const r of returned) {
      const day = storeDate(r.at, tz);
      const entry = byDay.get(day) ?? { amount: 0, missing: 0 };
      if (r.codAmount === null) entry.missing += 1;
      else entry.amount += r.codAmount;
      byDay.set(day, entry);
    }
    const withoutAmount = returned.filter((r) => r.codAmount === null).length;
    const rto: RtoCash = {
      connected: courierConnected && closed !== null,
      returnedParcels: returned.length,
      amount: withoutAmount === 0 ? Math.round(returned.reduce((s, r) => s + (r.codAmount ?? 0), 0) * 100) / 100 : null,
      knownAmount: Math.round(returned.reduce((s, r) => s + (r.codAmount ?? 0), 0) * 100) / 100,
      withoutAmount,
    };
    const rtoDaily: Array<{ date: string; value: number | null }> = [];
    for (let d = from; d <= to; d = addDateDays(d, 1)) {
      const e = byDay.get(d);
      rtoDaily.push({ date: d, value: !rto.connected ? null : e ? (e.missing > 0 ? null : Math.round(e.amount * 100) / 100) : 0 });
    }
    const onRoad = courierConnected && board && board.courierConnected ? onRoadCash(board.groups) : null;

    const providers = (claims?.providerEvidence ?? []).map((p) => ({ provider: p.provider as string, currency: p.currency, claimedValue: p.current.providerConversionValue }));
    const areas = returnsRead && returnsRead.courierConnected ? returnsRead.areas : null;

    return {
      currency: statement.currency,
      range: statement.range,
      courier: { connected: courierConnected },
      profitBreakdown: profitBreakdown(statement.total, rto),
      marginWarning: marginWarning(statement.total, goals?.targetMarginPercent ?? null),
      kpiSeries: {
        roas: { basis: statement.revenueBasis.applied, note: statement.revenueBasis.applied === 'DELIVERED' ? 'Net sales per 1 of ad spend, on delivered orders. An order counts on the day it arrived, the ads on the day they ran.' : 'Net sales per 1 of ad spend, on orders as placed. Delivered ROAS needs courier-confirmed delivery.', daily: roasSeries(statement.buckets.map((b) => ({ from: b.from, statement: b.statement }))) },
        rtoExposure: { state: rto.connected ? (withoutAmount > 0 ? 'PARTIAL' : 'KNOWN') : 'NEEDS_COURIER', total: rto.amount, knownTotal: rto.knownAmount, returnedParcels: rto.returnedParcels, daily: rtoDaily },
        cashMissing: { state: !courierConnected ? 'NEEDS_COURIER' : onRoad === null ? 'UNKNOWN' : 'KNOWN', value: onRoad, note: 'Cash on delivery still to collect from open parcels, right now. It has no daily history.' },
      },
      rtoByCity: !courierConnected ? { state: 'NEEDS_COURIER' as const, rows: [] } : areas ? { state: 'AVAILABLE' as const, storeReturnRate: areas.storeReturnRate, rows: areas.rows.slice(0, RTO_CITIES) } : { state: 'UNAVAILABLE' as const, rows: [] },
      monthSoFar: monthStatement
        ? { state: 'AVAILABLE' as const, from: monthStart, to: today, pace, cumulative: cumulative(monthStatement.buckets.map((b) => ({ from: b.from, statement: b.statement }))) }
        : { state: 'UNAVAILABLE' as const },
      platformClaim: claims
        ? { state: 'AVAILABLE' as const, ...platformClaim({ storeCurrency: statement.currency, storeSales: salesWithVat(statement.total), providers, vatAddedBack: statement.total.revenue.taxInPrices !== undefined }) }
        : { state: 'UNAVAILABLE' as const },
    };
  }
}

export const businessOverviewService = new BusinessOverviewService();
