import { AppError } from '../../errors/app-error.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { businessPerformanceService, monthRanges, PROFIT_AND_LOSS_FLAG, profitAndLossService } from '../business-performance/index.js';
import { dataQualityService } from '../data-quality/index.js';
import { courierModeService, deliveryService } from '../delivery/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { syncHealthService } from '../sync-health/index.js';
import { assessReadiness, isWholeMonthReport, REPORT_TYPES, type MissingItem, type ReportSource, type SourceReadiness, type SourceState } from './report-readiness.js';
import { ReportRepository } from './report.repository.js';
import { produceMoney, produceReview } from './review-producer.js';
import { produceAds, produceCustomers, produceMonthCosts, produceOwed, produceProducts, produceStock } from './sheet-producers.js';

export const REPORT_CONTRACT_VERSION = 1;
const MAX_PERIOD_DAYS = 366;
const dateOf = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

export interface ReportRequest {
  type: string;
  from: string;
  to: string;
}

function dayCount(from: string, to: string) {
  return Math.round((dateOf(to).getTime() - dateOf(from).getTime()) / 86_400_000) + 1;
}

type Producer = (storeId: string, range: { from: string; to: string; days: number }) => Promise<unknown>;

export class ReportService {
  constructor(
    private readonly repository: ReportRepository = new ReportRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly producers: Record<string, Producer> = defaultProducers(),
    private readonly flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService,
  ) {}

  /** What a report of this type and period could show right now, without making one. */
  async readiness(storeId: string, request: ReportRequest) {
    const { store, spec } = await this.validate(storeId, request);
    const sources = await this.sources(storeId);
    return { type: request.type, period: { from: request.from, to: request.to, timezone: store.ianaTimezone }, sources, ...assessReadiness(spec, sources), contractVersion: REPORT_CONTRACT_VERSION };
  }

  async create(storeId: string, userId: string | null, request: ReportRequest) {
    const { store } = await this.validate(storeId, request);
    const versions = await this.repository.versionsOf(storeId, request.type, dateOf(request.from), dateOf(request.to));
    if (versions.length > 0) {
      throw new AppError('A report for this period already exists. Create a correction instead of a second one.', 409, 'REPORT_ALREADY_EXISTS', { reportId: versions[versions.length - 1]!.id });
    }
    return this.make(storeId, store, userId, request, 1, null, null);
  }

  /** A deliberate new version of an existing report. The old one is kept and stays readable. */
  async correct(storeId: string, userId: string | null, reportId: string, reason: string) {
    const original = await this.repository.find(storeId, reportId);
    if (!original) throw new AppError('Report not found', 404, 'REPORT_NOT_FOUND');
    const versions = await this.repository.versionsOf(storeId, original.type, original.periodFrom, original.periodTo);
    const latest = versions[versions.length - 1]!;
    if (latest.id !== original.id) {
      throw new AppError('This version has already been corrected. Correct the latest version.', 409, 'REPORT_NOT_LATEST', { latestReportId: latest.id });
    }
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return this.make(storeId, store, userId, { type: original.type, from: isoDate(original.periodFrom), to: isoDate(original.periodTo) }, original.version + 1, original.id, reason);
  }

  async get(storeId: string, reportId: string) {
    const row = await this.repository.find(storeId, reportId);
    if (!row) throw new AppError('Report not found', 404, 'REPORT_NOT_FOUND');
    const versions = await this.repository.versionsOf(storeId, row.type, row.periodFrom, row.periodTo);
    return { ...this.shape(row), versions: versions.map((v) => this.summary(v)), isLatest: versions[versions.length - 1]!.id === row.id };
  }

  async list(storeId: string, input: { type?: string; includeSuperseded: boolean; limit: number; cursor?: string }) {
    const rows = await this.repository.list(storeId, input);
    const page = rows.slice(0, input.limit);
    return { items: page.map((r) => this.summary(r)), nextCursor: rows.length > input.limit ? page[page.length - 1]!.id : null };
  }

  /** A report as it would be made now, without saving it: for looking at an email before turning it on. */
  async preview(storeId: string, request: ReportRequest) {
    const { store } = await this.validate(storeId, request);
    const { missing, mode, content } = await this.produce(storeId, request);
    return { title: REPORT_TYPES[request.type]!.title, period: { from: request.from, to: request.to, timezone: store.ianaTimezone }, version: 1, completeness: missing.length === 0 ? 'COMPLETE' : 'PARTIAL', courierMode: mode, missing, content: JSON.parse(JSON.stringify(content)) as Record<string, unknown> };
  }

  private async produce(storeId: string, request: ReportRequest) {
    const spec = REPORT_TYPES[request.type]!;
    const [sources, mode, versions] = await Promise.all([this.sources(storeId), courierModeService.get(storeId), this.repository.versionMarkers(storeId)]);
    const readiness = assessReadiness(spec, sources);
    if (readiness.completeness === 'BLOCKED') {
      throw new AppError('This report cannot be made yet: every section is missing a required source.', 409, 'REPORT_BLOCKED', { missing: readiness.missing });
    }
    const range = { from: request.from, to: request.to, days: dayCount(request.from, request.to) };
    const content: Record<string, unknown> = {};
    const missing: MissingItem[] = [...readiness.missing];
    for (const section of readiness.produce) {
      const produce = this.producers[section];
      if (!produce) continue;
      try {
        content[section] = await produce(storeId, range);
      } catch (error) {
        // A section that cannot be read is withheld and says so; it is never saved as empty.
        missing.push({ section, source: 'SHOPIFY', state: 'NEEDS_ATTENTION', severity: 'WITHHELD', reason: `This section could not be read: ${error instanceof Error ? error.message : 'unknown error'}` });
      }
    }
    if (Object.keys(content).length === 0) {
      throw new AppError('This report cannot be made yet: no section could be read.', 409, 'REPORT_BLOCKED', { missing });
    }
    return { sources, mode, versions, content, missing };
  }

  private async make(storeId: string, store: { ianaTimezone: string }, userId: string | null, request: ReportRequest, version: number, supersedesId: string | null, reason: string | null) {
    const { sources, mode, versions, content, missing } = await this.produce(storeId, request);
    const row = await this.repository.create({
      storeId,
      type: request.type,
      periodFrom: dateOf(request.from),
      periodTo: dateOf(request.to),
      timezone: store.ianaTimezone,
      version,
      supersedesId,
      correctionReason: reason,
      completeness: missing.length === 0 ? 'COMPLETE' : 'PARTIAL',
      missing: missing as never,
      sources: sources as never,
      content: JSON.parse(JSON.stringify(content)),
      courierMode: mode,
      versions: versions as never,
      contractVersion: REPORT_CONTRACT_VERSION,
      createdByUserId: userId,
      createdAt: this.now(),
    });
    return this.shape(row);
  }

  private async validate(storeId: string, request: ReportRequest) {
    const spec = REPORT_TYPES[request.type];
    if (!spec) throw new AppError(`Unknown report type ${request.type}`, 400, 'REPORT_TYPE_UNKNOWN');
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    if (request.from > request.to) throw new AppError('The period starts after it ends', 400, 'REPORT_PERIOD_INVALID');
    if (request.to > addDateDays(today, -1)) throw new AppError('A report covers completed days only. Choose an end date before today.', 400, 'REPORT_PERIOD_NOT_COMPLETE');
    if (dayCount(request.from, request.to) > MAX_PERIOD_DAYS) throw new AppError(`A report covers at most ${MAX_PERIOD_DAYS} days`, 400, 'REPORT_PERIOD_TOO_LONG');
    if (isWholeMonthReport(request.type)) {
      const { range } = monthRanges(request.from.slice(0, 7), today);
      if (request.from !== range.from || request.to !== range.to) throw new AppError(`A ${REPORT_TYPES[request.type]!.title.toLowerCase()} report covers one whole calendar month`, 400, 'REPORT_PERIOD_INVALID');
      if (!(await this.flags.isEnabledOrThrow(storeId, PROFIT_AND_LOSS_FLAG))) {
        const reason = 'The profit and loss is not switched on for this store';
        throw new AppError(reason, 409, 'REPORT_BLOCKED', { missing: [{ section: 'profitAndLoss', reason }] });
      }
    }
    return { store, spec };
  }

  /** An ad account that has been read at least once, so an ads report has something to say. */
  async adsConnected(storeId: string): Promise<boolean> {
    return (await this.sources(storeId)).some((s) => ['META', 'TIKTOK', 'GOOGLE_ADS'].includes(s.source) && !['NOT_CONNECTED', 'NEVER_SYNCED'].includes(s.state));
  }

  private async sources(storeId: string): Promise<SourceReadiness[]> {
    const [health, courier] = await Promise.all([syncHealthService.read(storeId), this.repository.courierConnection(storeId)]);
    const out: SourceReadiness[] = (['SHOPIFY', 'META', 'TIKTOK', 'GOOGLE_ADS'] as const).map((source) => {
      const integration = health.integrations.find((i) => i.provider === source);
      if (!integration) return { source, state: 'NOT_CONNECTED', lastSuccessAt: null };
      const state: SourceState =
        integration.connectionStatus !== 'ACTIVE' ? 'NEEDS_ATTENTION' : integration.freshness === 'NEVER_SYNCED' ? 'NEVER_SYNCED' : integration.freshness === 'STALE' ? 'STALE' : 'READY';
      return { source, state, lastSuccessAt: integration.lastSuccessAt ? new Date(integration.lastSuccessAt).toISOString() : null };
    });
    const courierState: SourceState = !courier || ['DISCONNECTED', 'UNINSTALLED'].includes(courier.status) ? 'NOT_CONNECTED' : courier.status === 'ACTIVE' ? 'READY' : 'NEEDS_ATTENTION';
    out.push({ source: 'COURIER' satisfies ReportSource, state: courierState, lastSuccessAt: courier?.lastSyncedAt?.toISOString() ?? null });
    return out;
  }

  private summary(row: { id: string; type: string; periodFrom: Date; periodTo: Date; timezone: string; version: number; supersedesId: string | null; correctionReason: string | null; completeness: string; courierMode: string; createdByUserId: string | null; createdAt: Date }) {
    return {
      id: row.id, type: row.type, title: REPORT_TYPES[row.type]?.title ?? row.type, period: { from: isoDate(row.periodFrom), to: isoDate(row.periodTo), timezone: row.timezone },
      version: row.version, supersedesId: row.supersedesId, correctionReason: row.correctionReason, completeness: row.completeness, courierMode: row.courierMode,
      createdByUserId: row.createdByUserId, createdAt: row.createdAt,
    };
  }

  private shape(row: Awaited<ReturnType<ReportRepository['find']>> & object) {
    return { ...this.summary(row), missing: row.missing, sources: row.sources, versionsInForce: row.versions, contractVersion: row.contractVersion, content: row.content };
  }
}

function defaultProducers(): Record<string, Producer> {
  return {
    review: produceReview,
    money: produceMoney,
    adsReport: produceAds,
    stockReport: produceStock,
    productReport: produceProducts,
    customerReport: produceCustomers,
    monthCosts: produceMonthCosts,
    owedMoney: produceOwed,
    profitAndLoss: (storeId, range) => profitAndLossService.read(storeId, { month: range.from.slice(0, 7) }),
    commerce: (storeId, range) => businessPerformanceService.read(storeId, range),
    fulfilment: async (storeId, range) => (await deliveryService.overview(storeId, range)).shopify,
    courierOutcomes: async (storeId, range) => (await deliveryService.overview(storeId, range)).courier,
    dataQuality: (storeId, range) => dataQualityService.read(storeId, Math.min(range.days, 365)),
  };
}

export const reportService = new ReportService();
