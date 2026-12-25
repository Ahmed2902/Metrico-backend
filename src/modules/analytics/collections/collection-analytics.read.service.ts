import type { Prisma } from '../../../generated/prisma/client.js';
import {
  collectionAnalyticsReadRepository,
  type CollectionAnalyticsReadRepository,
  type RawCollectionMetricRow,
} from './collection-analytics.read.repository.js';
import { metricChanges } from '../../analytics-core/index.js';
import { pagination, windowResponse } from '../../analytics-core/index.js';
import type { AnalyticsWindows } from '../../analytics-core/index.js';

type CollectionMetrics = {
  orderCount: number;
  soldUnits: number;
  refundedUnits: number;
  netUnits: number;
  /** The three amounts are null together when `unknownRevenueLines` is above 0. */
  productRevenue: number | null;
  refunds: number | null;
  netProductRevenue: number | null;
  unknownRevenueLines: number;
};

function numeric(value: Prisma.Decimal | string | number | bigint | null): number {
  if (value === null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function metrics(row: RawCollectionMetricRow | undefined): CollectionMetrics {
  const soldUnits = numeric(row?.sold_units ?? null);
  const refundedUnits = numeric(row?.refunded_units ?? null);
  const productRevenue = numeric(row?.product_revenue ?? null);
  const refunds = numeric(row?.refunds ?? null);
  const unknownRevenueLines = numeric(row?.unknown_revenue_lines ?? null);
  const readable = unknownRevenueLines === 0;
  return {
    orderCount: numeric(row?.order_count ?? null),
    soldUnits,
    refundedUnits,
    netUnits: Math.max(0, soldUnits - refundedUnits),
    productRevenue: readable ? productRevenue : null,
    refunds: readable ? refunds : null,
    netProductRevenue: readable ? Math.max(0, productRevenue - refunds) : null,
    unknownRevenueLines,
  };
}

/**
 * Collection list analytics using current collection membership applied to historical order cohorts.
 * The database pages collections before joining membership/order facts, so response work is bounded
 * by the requested collection page rather than by the merchant's complete membership graph.
 */
export class CollectionAnalyticsReadService {
  constructor(
    private readonly repository: CollectionAnalyticsReadRepository = collectionAnalyticsReadRepository,
  ) {}

  async list(input: {
    storeId: string;
    currency: string;
    windows: AnalyticsWindows;
    page: number;
    limit: number;
  }) {
    const offset = (input.page - 1) * input.limit;
    const rows = await this.repository.listMetricRows({
      storeId: input.storeId,
      currency: input.currency,
      windows: input.windows,
      offset,
      limit: input.limit,
    });

    const total = numeric(rows[0]?.total_count ?? null);
    const groups = new Map<
      string,
      {
        collection: {
          id: string;
          shopifyCollectionId: string;
          title: string;
          handle: string | null;
          imageUrl: string | null;
          productCount: number;
        };
        current?: RawCollectionMetricRow;
        comparison?: RawCollectionMetricRow;
      }
    >();

    for (const row of rows) {
      if (!row.collection_id || !row.shopify_collection_id || !row.title || !row.period) continue;
      const group = groups.get(row.collection_id) ?? {
        collection: {
          id: row.collection_id,
          shopifyCollectionId: row.shopify_collection_id,
          title: row.title,
          handle: row.handle,
          imageUrl: row.image_url,
          productCount: numeric(row.product_count),
        },
      };
      if (row.period === 'CURRENT') group.current = row;
      else group.comparison = row;
      groups.set(row.collection_id, group);
    }

    return {
      window: windowResponse(input.windows),
      currency: input.currency,
      methodology: 'SHOPIFY_ORDER_COHORT_WITH_CURRENT_COLLECTION_MEMBERSHIP',
      membershipSnapshot: 'CURRENT' as const,
      pagination: pagination(input.page, input.limit, total),
      items: [...groups.values()].map((group) => {
        const current = metrics(group.current);
        const comparison = metrics(group.comparison);
        return {
          collection: group.collection,
          current,
          comparison,
          change: metricChanges(current, comparison),
        };
      }),
    };
  }
}

export const collectionAnalyticsReadService = new CollectionAnalyticsReadService();
