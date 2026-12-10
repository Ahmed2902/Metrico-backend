import { AppError } from '../../../errors/app-error.js';
import { productImageUrl } from '../../../lib/product-image.js';
import { storeDate, resolveAnalyticsWindows } from '../../../lib/store-dates.js';
import type { AnalyticsRangeQuery } from '../../analytics-core/index.js';
import { windowResponse } from '../../analytics-core/index.js';
import { pagination } from '../../analytics-core/index.js';
import {
  productDetailSupportRepository,
  type ProductDetailSupportRepository,
} from './product-detail-support.repository.js';

function nextDate(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export class ProductDetailSupportService {
  constructor(
    private readonly repository: ProductDetailSupportRepository = productDetailSupportRepository,
  ) {}

  async catalog(storeId: string, query: { page: number; limit: number; search?: string }) {
    const { rows, total } = await this.repository.catalogPage(storeId, query);
    return {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        imageUrl: productImageUrl(row.rawJson),
      })),
      pagination: pagination(query.page, query.limit, total),
    };
  }

  async images(storeId: string, productIds: string[]) {
    if (productIds.length === 0) return { items: [] };
    const rows = await this.repository.findImages(storeId, productIds);
    return {
      items: rows.map((row) => ({ productId: row.id, imageUrl: productImageUrl(row.rawJson) })),
    };
  }

  async inventoryHistory(
    storeId: string,
    productId: string,
    query: AnalyticsRangeQuery,
    now = new Date(),
  ) {
    const [store, product] = await this.repository.findStoreTimezoneAndProduct(storeId, productId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    if (!product) throw new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');

    const windows = resolveAnalyticsWindows(query, store.ianaTimezone, now);
    const [baselineRows, rows] = await Promise.all([
      this.repository.findInventoryBaseline(storeId, productId, windows.current.instantFrom),
      this.repository.findInventoryUpdates(
        storeId,
        productId,
        windows.current.instantFrom,
        windows.current.instantTo,
      ),
    ]);

    type Snapshot = (typeof rows)[number];
    const pairKey = (row: Snapshot) => `${row.inventoryItemId}:${row.locationId}`;
    const state = new Map<string, Snapshot>();
    for (const row of baselineRows) state.set(pairKey(row), row);

    const updatesByDate = new Map<string, Map<string, Snapshot>>();
    for (const row of rows) {
      const date = storeDate(row.observedAt, store.ianaTimezone);
      const daily = updatesByDate.get(date) ?? new Map<string, Snapshot>();
      daily.set(pairKey(row), row);
      updatesByDate.set(date, daily);
    }

    const points: Array<{
      date: string;
      available: number;
      incoming: number;
      committed: number;
      onHand: number;
    }> = [];
    for (
      let date = windows.current.fromDate;
      date <= windows.current.toDate;
      date = nextDate(date)
    ) {
      const updates = updatesByDate.get(date);
      if (updates) {
        for (const [key, row] of updates) state.set(key, row);
      }
      if (state.size === 0) continue;

      let available = 0;
      let incoming = 0;
      let committed = 0;
      let onHand = 0;
      for (const row of state.values()) {
        available += row.available;
        incoming += row.incoming;
        committed += row.committed;
        onHand += row.onHand;
      }
      points.push({ date, available, incoming, committed, onHand });
    }

    return {
      window: windowResponse(windows),
      product,
      methodology: 'CARRY_FORWARD_LATEST_VARIANT_LOCATION_BALANCE_SUM' as const,
      points,
    };
  }
}

export const productDetailSupportService = new ProductDetailSupportService();
