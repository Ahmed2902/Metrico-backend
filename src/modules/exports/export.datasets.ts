import type { PnlOrder } from '../business-performance/index.js';
import type { ExpenseAnswer } from '../costs/index.js';
import type { Column } from './table.js';

/**
 * What each export may contain (AHM-217). A dataset is an allow-list: only the columns listed here are ever written, so a new
 * field on an order cannot reach a file by accident. No dataset carries customer name, email, phone or address.
 */
export interface OrderExportRow {
  name: string;
  shopifyCreatedAt: Date;
  processedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  sourceName: string | null;
  isTest: boolean;
  currencyCode: string;
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string | null;
  lineItemCount: number;
  orderedQuantity: number;
  currentQuantity: number;
  currentSubtotalAmount: string | null;
  currentShippingAmount: string | null;
  currentTotalDiscountsAmount: string | null;
  currentTotalTaxAmount: string | null;
  currentTotalAmount: string | null;
  discountCodes: string[] | null;
  refundCount: number;
  refundedAmount: string | null;
}

/** Money to the cent. A cost shared between units has more decimals than anyone pays. */
const cents = (amount: number | null | undefined) => (amount === null || amount === undefined ? null : Math.round((amount + Number.EPSILON) * 100) / 100);
const money = (header: string, key: keyof OrderExportRow): Column<OrderExportRow> => ({ header, kind: 'number', value: (r) => r[key] as string | null });

export const ORDER_COLUMNS: ReadonlyArray<Column<OrderExportRow>> = [
  { header: 'Order', value: (r) => r.name, width: 14 },
  { header: 'Placed (store time)', value: (r) => r.shopifyCreatedAt, width: 20 },
  { header: 'Processed (store time)', value: (r) => r.processedAt, width: 20 },
  { header: 'Cancelled (store time)', value: (r) => r.cancelledAt, blank: '', width: 20 },
  { header: 'Cancel reason', value: (r) => r.cancelReason, blank: '' },
  { header: 'Channel', value: (r) => r.sourceName },
  { header: 'Test order', value: (r) => r.isTest },
  { header: 'Currency', value: (r) => r.currencyCode },
  { header: 'Payment status', value: (r) => r.displayFinancialStatus },
  { header: 'Fulfilment status', value: (r) => r.displayFulfillmentStatus },
  { header: 'Line items', kind: 'number', value: (r) => r.lineItemCount },
  { header: 'Quantity ordered', kind: 'number', value: (r) => r.orderedQuantity },
  { header: 'Quantity now', kind: 'number', value: (r) => r.currentQuantity },
  money('Subtotal', 'currentSubtotalAmount'),
  money('Shipping charged', 'currentShippingAmount'),
  money('Discounts', 'currentTotalDiscountsAmount'),
  money('Tax', 'currentTotalTaxAmount'),
  money('Total', 'currentTotalAmount'),
  { header: 'Discount codes', value: (r) => (r.discountCodes && r.discountCodes.length > 0 ? r.discountCodes.join('; ') : null), blank: '' },
  { header: 'Refunds', kind: 'number', value: (r) => r.refundCount },
  money('Refunded', 'refundedAmount'),
];

export interface ProductExportRow {
  title: string;
  handle: string | null;
  productType: string | null;
  vendor: string | null;
  status: string | null;
  tags: string[] | null;
  variantCount: number;
  tracksInventory: boolean | null;
  totalInventory: number | null;
  availableInventory: number;
  onHandInventory: number;
  incomingInventory: number;
  minPrice: string | null;
  maxPrice: string | null;
  publishedAt: Date | null;
  shopifyUpdatedAt: Date | null;
}

export const PRODUCT_COLUMNS: ReadonlyArray<Column<ProductExportRow>> = [
  { header: 'Product', value: (r) => r.title, width: 36 },
  { header: 'Handle', value: (r) => r.handle },
  { header: 'Type', value: (r) => r.productType, blank: '' },
  { header: 'Vendor', value: (r) => r.vendor, blank: '' },
  { header: 'Status', value: (r) => r.status },
  { header: 'Tags', value: (r) => (r.tags && r.tags.length > 0 ? r.tags.join('; ') : null), blank: '' },
  { header: 'Variants', kind: 'number', value: (r) => r.variantCount },
  { header: 'Tracks inventory', value: (r) => r.tracksInventory },
  { header: 'Total inventory', kind: 'number', value: (r) => r.totalInventory },
  { header: 'Available', kind: 'number', value: (r) => r.availableInventory },
  { header: 'On hand', kind: 'number', value: (r) => r.onHandInventory },
  { header: 'Incoming', kind: 'number', value: (r) => r.incomingInventory },
  { header: 'Lowest price', kind: 'number', value: (r) => r.minPrice },
  { header: 'Highest price', kind: 'number', value: (r) => r.maxPrice },
  { header: 'Published (store time)', value: (r) => r.publishedAt, blank: 'Not published', width: 20 },
  { header: 'Updated (store time)', value: (r) => r.shopifyUpdatedAt, width: 20 },
];

/** A lost or stuck parcel, as a courier claim needs it (AHM-293). Order name and tracking number only: no customer data. */
export interface LostStuckExportRow {
  kind: string;
  orderName: string | null;
  trackingNumber: string | null;
  status: string;
  courierStatus: string | null;
  daysStuck: number;
  currency: string | null;
  codAmount: number | null;
  productCost: number | null;
  amountAtStake: number | null;
  lastEvent: { occurredAt: string; label: string } | null;
}

export const LOST_STUCK_COLUMNS: ReadonlyArray<Column<LostStuckExportRow>> = [
  { header: 'Problem', value: (r) => (r.kind === 'LOST_OR_DAMAGED' ? 'Lost or damaged' : 'Stuck'), width: 16 },
  { header: 'Order', value: (r) => r.orderName, width: 14 },
  { header: 'Tracking number', value: (r) => r.trackingNumber, width: 20 },
  { header: 'Status', value: (r) => r.status, width: 18 },
  { header: 'Courier status', value: (r) => r.courierStatus, width: 22 },
  { header: 'Days in this status', kind: 'number', value: (r) => r.daysStuck },
  { header: 'Currency', value: (r) => r.currency },
  { header: 'Cash on delivery', kind: 'number', value: (r) => r.codAmount },
  { header: 'Product cost', kind: 'number', value: (r) => cents(r.productCost) },
  { header: 'Amount at stake', kind: 'number', value: (r) => cents(r.amountAtStake) },
  { header: 'Last courier event', value: (r) => (r.lastEvent ? `${r.lastEvent.occurredAt.slice(0, 16).replace('T', ' ')} UTC ${r.lastEvent.label}` : null), width: 34 },
];

const REPEAT_TEXT: Record<ExpenseAnswer['repeat'], string> = { ONCE: 'Once', WEEKLY: 'Every week', BIWEEKLY: 'Every 2 weeks', MONTHLY: 'Every month', QUARTERLY: 'Every 3 months', YEARLY: 'Every year' };
/** Expenses as the merchant entered them (AHM-324). Notes and who is paid stay out of the file. */
export const EXPENSE_COLUMNS: ReadonlyArray<Column<ExpenseAnswer>> = [
  { header: 'Expense', value: (r) => r.name, width: 30 },
  { header: 'In profit', value: (r) => r.kind === 'EXPENSE' },
  { header: 'Group', value: (r) => r.groupName, blank: '', width: 18 },
  { header: 'Category', value: (r) => r.category, blank: '' },
  { header: 'Department', value: (r) => r.departmentName, blank: '', width: 18 },
  { header: 'Amount per payment', kind: 'number', value: (r) => r.amount },
  { header: 'Currency', value: (r) => r.currencyCode },
  { header: 'Repeats', value: (r) => REPEAT_TEXT[r.repeat], width: 16 },
  { header: 'Payment day', kind: 'number', value: (r) => r.payDay, blank: '' },
  { header: 'Covers the month before', value: (r) => r.coversMonth === 'BEFORE' },
  { header: 'Start', value: (r) => r.startDate, width: 12 },
  { header: 'End', value: (r) => r.endDate, blank: '', width: 12 },
  { header: 'State', value: (r) => r.state },
  { header: 'Marked paid by hand', value: (r) => r.trackPayments },
  { header: 'Next payment', value: (r) => r.nextPayment?.date ?? null, blank: '', width: 12 },
  { header: 'Next payment status', value: (r) => r.nextPayment?.status ?? null, blank: '', width: 16 },
  { header: 'VAT %', kind: 'number', value: (r) => r.vatPercent, blank: 'Not said' },
  { header: 'VAT on top of the amount', value: (r) => (r.vatPercent ? r.vatOnTop : null), blank: '' },
];

/** The lines of a month's profit and loss, in the page's order (docs/PROFIT_AND_LOSS.md). An unknown amount is an empty cell beside its state. */
export interface ProfitAndLossExportRow {
  key: string;
  label: string;
  amount: number | null;
  state: string;
  previous: number | null;
  change: number | null;
}
export const PROFIT_AND_LOSS_COLUMNS: ReadonlyArray<Column<ProfitAndLossExportRow>> = [
  { header: 'Key', value: (r) => r.key },
  { header: 'Line', value: (r) => r.label, width: 40 },
  { header: 'Amount', value: (r) => cents(r.amount), kind: 'number', blank: '' },
  { header: 'State', value: (r) => r.state },
  { header: 'Month before', value: (r) => cents(r.previous), kind: 'number', blank: '' },
  { header: 'Change', value: (r) => cents(r.change), kind: 'number', blank: '' },
];

/** Every order behind a month's profit and loss. An amount that is not known is an empty cell, and `Not known` says why. */
export type ProfitAndLossOrderExportRow = PnlOrder & { name: string | null };
type PnlOrderAmountKey = keyof PnlOrder['amounts'];
const orderAmount = (key: PnlOrderAmountKey) => (r: ProfitAndLossOrderExportRow) => cents(r.amounts[key]);
const ORDER_AMOUNTS: ReadonlyArray<[string, PnlOrderAmountKey]> = [
  ['Gross sales', 'grossSales'], ['Discounts', 'discounts'], ['Refunds', 'refunds'], ['VAT in prices', 'taxInPrices'], ['Net sales', 'netSales'], ['Product costs', 'productCosts'],
  ['Shipping charged', 'shippingCharged'], ['Shipping cost', 'shippingCost'], ['Payment fees', 'paymentFees'], ['Other order costs', 'otherOrderCosts'], ['Profit of the order', 'profit'],
];
export const PROFIT_AND_LOSS_ORDER_COLUMNS: ReadonlyArray<Column<ProfitAndLossOrderExportRow>> = [
  { header: 'Order', value: (r) => r.name },
  { header: 'Date', value: (r) => r.date, width: 12 },
  ...ORDER_AMOUNTS.map(([header, key]) => ({ header, value: orderAmount(key), kind: 'number' as const, blank: '' })),
  { header: 'Not known', value: (r) => [...r.missing, ...(r.returnNotChecked ? ['RETURN_NOT_CHECKED'] : [])].join(' '), blank: '', width: 30 },
];
