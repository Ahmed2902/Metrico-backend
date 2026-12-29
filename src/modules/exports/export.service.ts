import type { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { storeDate } from '../../lib/store-dates.js';
import { reportService, withoutInternalParts } from '../reports/index.js';
import { profitAndLossOrdersQuerySchema, profitAndLossQuerySchema, profitAndLossService } from '../business-performance/index.js';
import { expenseListQuerySchema, expenseService, type ExpenseAnswer } from '../costs/index.js';
import { shopifyOrdersQuerySchema, shopifyProductsQuerySchema, shopifyReadService } from '../shopify/index.js';
import { EXPENSE_COLUMNS, LOST_STUCK_COLUMNS, ORDER_COLUMNS, PRODUCT_COLUMNS, PROFIT_AND_LOSS_COLUMNS, PROFIT_AND_LOSS_ORDER_COLUMNS, type ProfitAndLossExportRow, type ProfitAndLossOrderExportRow, type LostStuckExportRow, type OrderExportRow, type ProductExportRow } from './export.datasets.js';
import { lostStuckService } from '../shipments/index.js';
import { ExportRepository } from './export.repository.js';
import { renderReportPdf, type ReportForPdf } from './report-pdf.js';
import { buildXlsx, csvHeader, csvRows, type Column } from './table.js';

/** Largest table written in one file. Beyond this the merchant narrows the filters; a file is never silently cut short. */
export const MAX_EXPORT_ROWS = 50_000;
const PAGE_SIZE = 100;

export type TableFormat = 'csv' | 'xlsx';
export interface Page<Row> {
  items: Row[];
  total: number;
  hasMore: boolean;
}
export interface Dataset<Row> {
  key: string;
  title: string;
  columns: ReadonlyArray<Column<Row>>;
  /** Parses the same filters the list endpoint accepts. The caller's page and limit are ignored: an export is every matching row. */
  parse: (query: Record<string, unknown>) => unknown;
  page: (storeId: string, filters: unknown, page: number) => Promise<Page<Row>>;
}

const withPaging = (query: Record<string, unknown>, page: number) => ({ ...query, page, limit: PAGE_SIZE });
function datasets(): Record<string, Dataset<never>> {
  const orders: Dataset<OrderExportRow> = {
    key: 'orders',
    title: 'Orders',
    columns: ORDER_COLUMNS,
    parse: (q) => shopifyOrdersQuerySchema.parse(withPaging(q, 1)),
    page: (storeId, filters, page) => shopifyReadService.listOrders(storeId, { ...(filters as object), page, limit: PAGE_SIZE } as never) as Promise<Page<OrderExportRow>>,
  };
  const products: Dataset<ProductExportRow> = {
    key: 'products',
    title: 'Products',
    columns: PRODUCT_COLUMNS,
    parse: (q) => shopifyProductsQuerySchema.parse(withPaging(q, 1)),
    page: (storeId, filters, page) => shopifyReadService.listProducts(storeId, { ...(filters as object), page, limit: PAGE_SIZE } as never) as Promise<Page<ProductExportRow>>,
  };
  const lostStuck: Dataset<LostStuckExportRow> = {
    key: 'lost-stuck',
    title: 'Lost and stuck parcels',
    columns: LOST_STUCK_COLUMNS,
    parse: () => ({}),
    page: async (storeId, _filters, page) => {
      const read = await lostStuckService.read(storeId, page, PAGE_SIZE);
      return { items: read.items as LostStuckExportRow[], total: read.total, hasMore: read.hasMore };
    },
  };
  const expenses: Dataset<ExpenseAnswer> = {
    key: 'expenses',
    title: 'Expenses',
    columns: EXPENSE_COLUMNS,
    parse: (q) => expenseListQuerySchema.parse(withPaging(q, 1)),
    page: async (storeId, filters, page) => {
      await expenseService.requireEnabled(storeId);
      const { items, pagination } = await expenseService.list(storeId, { ...(filters as object), page, limit: PAGE_SIZE });
      return { items, total: pagination.total, hasMore: page < pagination.pages };
    },
  };
  const profitAndLoss: Dataset<ProfitAndLossExportRow> = {
    key: 'profit-and-loss',
    title: 'Profit and loss',
    columns: PROFIT_AND_LOSS_COLUMNS,
    parse: (q) => profitAndLossQuerySchema.parse({ month: q.month }),
    page: async (storeId, filters) => {
      const { lines } = await profitAndLossService.read(storeId, filters as { month?: string });
      return { items: lines, total: lines.length, hasMore: false };
    },
  };
  const profitAndLossOrders: Dataset<ProfitAndLossOrderExportRow> = {
    key: 'profit-and-loss-orders',
    title: 'Profit and loss, orders',
    columns: PROFIT_AND_LOSS_ORDER_COLUMNS,
    parse: (q) => profitAndLossOrdersQuerySchema.parse({ month: q.month, show: q.show, sort: q.sort, direction: q.direction }),
    // Whole at once: every page would work the month out again.
    page: async (storeId, filters) => {
      const items = await profitAndLossService.allOrders(storeId, filters as z.infer<typeof profitAndLossOrdersQuerySchema>);
      return { items, total: items.length, hasMore: false };
    },
  };
  return { orders: orders as never, products: products as never, 'lost-stuck': lostStuck as never, expenses: expenses as never, 'profit-and-loss': profitAndLoss as never, 'profit-and-loss-orders': profitAndLossOrders as never };
}
export const EXPORT_DATASETS = Object.keys(datasets());

export interface TableExport {
  filename: string;
  contentType: string;
  /** Rows the file will contain, known before any row is written. */
  total: number;
  /** CSV is written page by page; XLSX is built whole. */
  chunks: () => AsyncGenerator<Buffer>;
}

export class ExportService {
  constructor(
    private readonly repository: ExportRepository = new ExportRepository(),
    private readonly sets: Record<string, Dataset<never>> = datasets(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async table(storeId: string, datasetKey: string, format: TableFormat, query: Record<string, unknown>): Promise<TableExport> {
    const dataset = this.sets[datasetKey] as Dataset<unknown> | undefined;
    if (!dataset) throw new AppError(`Unknown export ${datasetKey}`, 404, 'EXPORT_UNKNOWN');
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const filters = dataset.parse(query);
    const first = await dataset.page(storeId, filters, 1);
    if (first.total > MAX_EXPORT_ROWS) {
      throw new AppError(`This export has ${first.total} rows. The most one file holds is ${MAX_EXPORT_ROWS}. Narrow the filters (for example a shorter date range) and export again.`, 413, 'EXPORT_TOO_LARGE', { total: first.total, max: MAX_EXPORT_ROWS });
    }
    const timeZone = store.ianaTimezone;
    const columns = dataset.columns;
    const stamp = storeDate(this.now(), timeZone);
    const filename = `${dataset.key}-${stamp}.${format}`;

    const pages = async function* (): AsyncGenerator<unknown[]> {
      yield first.items;
      let more = first.hasMore;
      for (let page = 2; more && page <= Math.ceil(MAX_EXPORT_ROWS / PAGE_SIZE) + 1; page++) {
        const next = await dataset.page(storeId, filters, page);
        yield next.items;
        more = next.hasMore;
      }
    };

    if (format === 'csv') {
      return {
        filename, total: first.total, contentType: 'text/csv; charset=utf-8',
        chunks: async function* () {
          yield Buffer.from(csvHeader(columns));
          for await (const items of pages()) yield Buffer.from(csvRows(columns, items, timeZone));
        },
      };
    }
    return {
      filename, total: first.total, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      chunks: async function* () {
        const rows: unknown[] = [];
        for await (const items of pages()) rows.push(...items);
        yield buildXlsx(dataset.title, columns, rows, timeZone);
      },
    };
  }

  /** A report snapshot as PDF, from the stored snapshot only. A superseded version stays downloadable and says so. `outside`: for someone who is not in the store. */
  async reportPdf(storeId: string, reportId: string, outside = false) {
    const report = (await reportService.get(storeId, reportId)) as unknown as ReportForPdf;
    const body = renderReportPdf(outside ? { ...report, content: withoutInternalParts(report.content) } : report);
    const filename = `${report.type.toLowerCase().replace(/_/g, '-')}-${report.period.from}-to-${report.period.to}-v${report.version}.pdf`;
    return { filename, contentType: 'application/pdf', body };
  }
}

export const exportService = new ExportService();
