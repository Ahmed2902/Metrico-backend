import { z } from 'zod';

import { AppError } from '../../../errors/app-error.js';
import { addDateDays, resolveAnalyticsWindows } from '../../../lib/store-dates.js';
import { IntelligenceContextReadRepository } from '../../analytics-core/index.js';
import { unifiedAdvertisingScopeService, type UnifiedAdvertisingScopeService } from '../scope/advertising-scope.service.js';
import { unifiedAdvertisingRangeQuerySchema } from '../read/advertising.schema.js';
import { arrange, buildRow, SORT_KEYS } from './ad-manager.js';
import { AdManagerRepository } from './ad-manager.repository.js';

export const adManagerQuerySchema = unifiedAdvertisingRangeQuerySchema.and(
  z.object({
    level: z.enum(['campaign', 'ad']).default('campaign'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    search: z.string().trim().max(150).optional(),
    status: z.enum(['ALL', 'ACTIVE', 'PAUSED', 'OTHER']).default('ALL'),
    activity: z.enum(['ALL', 'SPENDING', 'NO_SPEND']).default('ALL'),
    sort: z.enum(SORT_KEYS).default('spend'),
    direction: z.enum(['asc', 'desc']).default('desc'),
  }),
);
export type AdManagerQuery = z.infer<typeof adManagerQuerySchema>;

/** The ad manager table: campaigns or ads with the columns, totals and filter counts Analify shows. Read-only. */
export class AdManagerService {
  constructor(
    private readonly scope: UnifiedAdvertisingScopeService = unifiedAdvertisingScopeService,
    private readonly repository: AdManagerRepository = new AdManagerRepository(),
    private readonly context = new IntelligenceContextReadRepository(),
  ) {}

  async read(storeId: string, query: AdManagerQuery, now = new Date()) {
    const context = await this.context.getContext(storeId);
    if (!context) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const windows = resolveAnalyticsWindows({ from: query.from, to: query.to, days: query.days }, context.ianaTimezone, now);
    const scope = await this.scope.resolve({ storeId, provider: query.provider, accountId: query.accountId, currency: query.currency });
    const from = windows.current.fromDate;
    const to = windows.current.toDate;
    const dates: string[] = [];
    for (let d = from; d <= to; d = addDateDays(d, 1)) dates.push(d);
    const [identities, facts] = await Promise.all([
      this.repository.identities(query.level, scope.accounts, query.search),
      this.repository.facts(query.level, scope.accounts.map((a) => a.id), windows.current.metaFrom, windows.current.metaTo),
    ]);
    const rows = identities.map((identity) => buildRow(identity, facts.get(identity.id) ?? [], { dates }));
    return {
      level: query.level,
      window: { from, to, days: dates.length },
      ...arrange(rows, { status: query.status, activity: query.activity, provider: query.provider, sort: query.sort, direction: query.direction, page: query.page, limit: query.limit, singleDay: dates.length === 1 }),
      page: query.page,
      limit: query.limit,
      notes: [
        'Results and revenue are what each platform attributes to itself, not Shopify revenue.',
        'Add to cart, landing page views and video figures are stored for Meta only; other platforms show null.',
        'Reach and frequency are not additive across days, so they are shown for a single-day range only.',
        'A day the platform sent no row for is null in the spend series, not 0.',
      ],
    };
  }
}

export const adManagerService = new AdManagerService();
