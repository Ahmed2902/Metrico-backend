import { Prisma } from '../../../../src/generated/prisma/client.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => {
  const written = { order: [] as Array<Record<string, unknown>>, line: [] as Array<Record<string, unknown>>, shippingTax: [] as unknown[], refundShipping: [] as unknown[] };
  const tx = {
    shopifyOrderRedaction: { findUnique: async () => null },
    order: { upsert: async (q: { update: Record<string, unknown> }) => { written.order.push(q.update); return { id: 'order-1' }; }, updateMany: async () => ({ count: 0 }) },
    product: { findMany: async () => [] }, productVariant: { findMany: async () => [] },
    orderLineItem: { findMany: async () => [], createMany: async (q: { data: Array<Record<string, unknown>> }) => { written.line.push(...q.data); } },
  };
  return { written, prisma: { $executeRaw: async () => 0, $transaction: (run: (client: typeof tx) => unknown) => run(tx), order: { updateMany: async (q: unknown) => { written.shippingTax.push(q); return { count: 1 }; } },
    refund: { updateMany: async (q: { data: unknown }) => { written.refundShipping.push(q.data); return { count: 1 }; }, findMany: async () => [{ shopifyRefundId: 'gid://shopify/Refund/1' }] } } };
});
vi.mock('../../../../src/lib/prisma.js', () => ({ prisma: db.prisma }));

import { AppError } from '../../../../src/errors/app-error.js';
import type { ShopifyBulkService } from '../../../../src/modules/shopify/bulk/shopify-bulk.service.js';
import { queryWithoutDeniedFields } from '../../../../src/modules/shopify/order/shopify-order.optional-fields.js';
import { ORDER_DETAILS_QUERY, ORDER_HISTORY_BULK_QUERY, REFUND_DETAILS_QUERY } from '../../../../src/modules/shopify/order/shopify-order.queries.js';
import { ShopifyOrderRepository } from '../../../../src/modules/shopify/order/shopify-order.repository.js';
import { ShopifyOrderService } from '../../../../src/modules/shopify/order/shopify-order.service.js';
import { currentShippingTax, ORDER_TAX_FIELDS, withoutSelection } from '../../../../src/modules/shopify/order/shopify-order.tax-fields.js';
import type { ShopifyApiService } from '../../../../src/modules/shopify/shared/shopify-api.service.js';

const money = (amount: string, currencyCode = 'EGP') => ({ amount, currencyCode });
const bag = (amount: string, currencyCode = 'EGP') => ({ shopMoney: money(amount, currencyCode), presentmentMoney: money(amount, currencyCode) });
const tax = (...amounts: string[]) => amounts.map((amount) => ({ priceSet: { shopMoney: money(amount) }, channelLiable: false }));
const balanced = (query: string) => query.split('{').length === query.split('}').length;

const context = { storeId: 'store-1', shop: 'example.myshopify.com', accessToken: 'token', connectionId: 'connection-1', apiVersion: '2026-07', syncRunId: 'run-1' };
const header = (over: object = {}) => ({
  id: 'gid://shopify/Order/1', name: '#1', createdAt: '2026-12-01T10:00:00.000Z', test: false, currencyCode: 'EGP', discountCodes: [], refunds: [],
  currentSubtotalPriceSet: bag('228.00'), currentShippingPriceSet: bag('57.00'), currentTotalDiscountsSet: bag('0'), currentTotalTaxSet: bag('35.00'), currentTotalPriceSet: bag('285.00'), ...over,
});
const line = (over: object = {}) => ({
  id: 'gid://shopify/LineItem/1', title: 'Shirt', quantity: 2, currentQuantity: 2, requiresShipping: true, restockable: true,
  originalUnitPriceSet: bag('114.00'), originalTotalSet: bag('228.00'), discountedTotalSet: bag('228.00'), discountedUnitPriceAfterAllDiscountsSet: bag('114.00'), totalDiscountSet: bag('0'), discountAllocations: [], ...over,
});
const shippingLine = (over: object = {}) => ({ id: 'gid://shopify/ShippingLine/1', isRemoved: false, taxLines: tax('7.00'), ...over });
const refundHeader = { id: 'gid://shopify/Refund/1', totalRefundedSet: bag('57.00') };

function build(responses: unknown[], rows: unknown[] = []) {
  const request = vi.fn();
  for (const response of responses) if (response instanceof Error) request.mockRejectedValueOnce(response); else request.mockResolvedValueOnce(response);
  const repository = new ShopifyOrderRepository();
  const saveRefund = vi.spyOn(repository, 'upsertRefundWithLineItems').mockResolvedValue(true);
  const startQuery = vi.fn().mockResolvedValue({ id: 'bulk-1', status: 'CREATED' });
  const bulk = {
    startQuery,
    getStatus: async () => ({ id: 'bulk-1', status: 'COMPLETED', url: 'https://storage.example/orders.jsonl' }),
    streamJsonl: async function* () { for (const row of rows) yield row; },
  } as unknown as ShopifyBulkService;
  return { request, saveRefund, startQuery, service: new ShopifyOrderService(repository, { requestAdminGraphql: request } as unknown as ShopifyApiService, bulk) };
}
const page = (order: object, lines: object[], shippingLines?: object, next: string | null = null) => ({
  order: { ...order, lineItems: { nodes: lines, pageInfo: { hasNextPage: next !== null, endCursor: next } }, ...(shippingLines ? { shippingLines } : {}) },
});
const connection = (...nodes: object[]) => ({ nodes, pageInfo: { hasNextPage: false } });
const refund = (refundShippingLines?: object) => ({ refund: { ...refundHeader, refundLineItems: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }, ...(refundShippingLines ? { refundShippingLines } : {}) } });
const transactions = { refund: { id: refundHeader.id, transactions: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } };
const query = (request: ReturnType<typeof vi.fn>, call: number) => (request.mock.calls[call]![0] as { query: string }).query;

beforeEach(() => { db.written.order = []; db.written.line = []; db.written.shippingTax = []; db.written.refundShipping = []; });

describe('the tax of the shipping still charged', () => {
  const shipping = (over: Partial<Parameters<typeof currentShippingTax>[0]> = {}) =>
    currentShippingTax({ currencyCode: 'EGP', taxesIncluded: true, shipping: money('57.00'), lines: [shippingLine()], refunds: [], ...over });
  const back = (amount: string | null, id: string | null = 'gid://shopify/ShippingLine/1') => connection({ shippingLine: { id }, taxAmountSet: amount === null ? null : bag(amount) }) as never;

  it('is the sum of the tax lines, less what was refunded', () => {
    expect(shipping()).toBe('7');
    expect(shipping({ lines: [shippingLine({ taxLines: tax('5.00', '2.00') })] })).toBe('7');
    expect(shipping({ shipping: money('0.00'), refunds: [back('7.00')] })).toBe('0');
    expect(shipping({ shipping: money('28.50'), refunds: [back('3.50')] })).toBe('3.5');
  });

  it('is 0 only when Shopify says there is no tax', () => {
    expect(shipping({ lines: [shippingLine({ taxLines: [] })] })).toBe('0');
    expect(shipping({ lines: [], shipping: money('0.00') })).toBe('0');
    expect(shipping({ lines: [] })).toBeNull();
    expect(shipping({ lines: [shippingLine({ taxLines: undefined })] })).toBeNull();
  });

  it('leaves a removed line out, together with its refund', () => {
    const removed = shippingLine({ id: 'gid://shopify/ShippingLine/2', isRemoved: true, taxLines: undefined });
    expect(shipping({ lines: [shippingLine(), removed], refunds: [back('3.00', 'gid://shopify/ShippingLine/2')] })).toBe('7');
  });

  it('is null when a part cannot be read or does not fit', () => {
    expect(shipping({ lines: null })).toBeNull();
    expect(shipping({ lines: [shippingLine({ taxLines: [{ priceSet: { shopMoney: money('7.00', 'USD') } }] })] })).toBeNull();
    for (const amount of ['-7.00', '7e0', 'x']) expect(shipping({ lines: [shippingLine({ taxLines: tax(amount) })] })).toBeNull();
    expect(shipping({ refunds: [undefined] })).toBeNull();
    expect(shipping({ refunds: [back(null)] })).toBeNull();
    expect(shipping({ refunds: [back('7.01')] })).toBeNull();
    expect(shipping({ refunds: [back('1.00', 'gid://shopify/ShippingLine/9')] })).toBeNull();
    expect(shipping({ refunds: [{ nodes: [], pageInfo: { hasNextPage: true } }] })).toBeNull();
  });

  it('is never above a price that holds it, and is not limited by a price it is added to', () => {
    expect(shipping({ shipping: money('6.00') })).toBeNull();
    expect(shipping({ shipping: money('6.00'), taxesIncluded: undefined })).toBeNull();
    expect(shipping({ shipping: money('6.00'), taxesIncluded: false })).toBe('7');
  });
});

describe('what the order queries ask for', () => {
  it('asks for every tax field in the single order, the refund and the export', () => {
    for (const field of ['taxesIncluded', 'shippingLines', 'taxLines', 'priceAfterAllDiscountsBeforeTaxesSet']) {
      expect(ORDER_DETAILS_QUERY).toContain(field);
      expect(ORDER_HISTORY_BULK_QUERY).toContain(field);
    }
    expect(REFUND_DETAILS_QUERY).toContain('refundShippingLines');
    // A connection inside the list `refunds` is refused by a bulk operation.
    expect(ORDER_HISTORY_BULK_QUERY).not.toContain('refundShippingLines');
  });

  it('can leave each of them out and stay a well-formed query', () => {
    for (const source of [ORDER_DETAILS_QUERY, REFUND_DETAILS_QUERY, ORDER_HISTORY_BULK_QUERY]) for (const field of ORDER_TAX_FIELDS) {
      const without = withoutSelection(source, field);
      expect(without).not.toMatch(new RegExp(`\\b${field}\\b`));
      expect(balanced(without)).toBe(true);
      expect(queryWithoutDeniedFields(source, `Field '${field}' doesn't exist on type 'X'`)).toBe(without);
    }
    expect(withoutSelection(REFUND_DETAILS_QUERY, 'shippingLines')).toBe(REFUND_DETAILS_QUERY);
  });

  it('drops the tracking numbers, then only the tax fields, when Shopify finds the query too expensive', () => {
    const tooExpensive = 'Query cost is 1302, which exceeds the single query max cost limit (1000).';
    const first = queryWithoutDeniedFields(ORDER_DETAILS_QUERY, tooExpensive);
    expect(first).toBe(withoutSelection(ORDER_DETAILS_QUERY, 'fulfillments'));
    for (const field of ORDER_TAX_FIELDS.filter((f) => f !== 'refundShippingLines')) expect(first).toMatch(new RegExp(`\\b${field}\\b`));
    const cheaper = queryWithoutDeniedFields(first, tooExpensive);
    for (const field of ORDER_TAX_FIELDS) expect(cheaper).not.toMatch(new RegExp(`\\b${field}\\b`));
    for (const field of ['discountAllocations', 'paymentGatewayNames', 'firstVisit']) expect(cheaper).toContain(field);
    expect(balanced(cheaper)).toBe(true);
  });

  it('does not ask an older connection for the value before tax', async () => {
    const { service, request, startQuery } = build([page(header(), [line()])]);
    const older = { ...context, apiVersion: '2026-04' };
    await service.reconcileOrder(older, 'gid://shopify/Order/1');
    await service.startBulkBackfill(older);
    for (const sent of [query(request, 0), startQuery.mock.calls[0]![1] as string]) {
      expect(sent).not.toContain('priceAfterAllDiscountsBeforeTaxesSet');
      expect(sent).toContain('taxesIncluded');
    }
    await service.startBulkBackfill(context);
    expect(startQuery.mock.calls[1]![1]).toContain('priceAfterAllDiscountsBeforeTaxesSet');
  });
});

describe('importing one order', () => {
  it('stores what Shopify sent, from every page of its lines', async () => {
    const { service } = build([
      page(header({ taxesIncluded: true }), [line({ taxLines: tax('28.00'), priceAfterAllDiscountsBeforeTaxesSet: bag('200.00') })], connection(shippingLine()), 'c1'),
      page(header({ taxesIncluded: true }), [line({ id: 'gid://shopify/LineItem/2', taxLines: [] })], connection(shippingLine())),
    ]);
    await service.reconcileOrder(context, 'gid://shopify/Order/1');
    expect(db.written.order[0]).toMatchObject({ taxesIncluded: true, currentShippingTaxAmount: '7' });
    expect(db.written.line[0]).toMatchObject({ taxLines: tax('28.00'), priceAfterDiscountsBeforeTax: '200.00' });
    // An empty list is known: no tax.
    expect(db.written.line[1]).toMatchObject({ taxLines: [] });
    expect(db.written.shippingTax).toEqual([]);
  });

  it('sets the tax back to "not read" when a later read comes without it, so it never stands beside newer prices', async () => {
    const { service } = build([page(header(), [line()])]);
    await service.reconcileOrder(context, 'gid://shopify/Order/1');
    expect(db.written.order[0]).toMatchObject({ currentShippingTaxAmount: null });
    expect(db.written.line[0]).toMatchObject({ taxLines: Prisma.DbNull, priceAfterDiscountsBeforeTax: null });
    // This one never changes for an order.
    expect(db.written.order[0]).not.toHaveProperty('taxesIncluded');
  });

  it('reads an order of 150 lines in two pages of at most 100, with the tax of every line', async () => {
    const lines = Array.from({ length: 150 }, (_, i) => line({ id: `gid://shopify/LineItem/${i + 1}`, taxLines: tax(`${i + 1}.00`), priceAfterAllDiscountsBeforeTaxesSet: bag('200.00') }));
    const { service, request } = build([
      page(header({ taxesIncluded: true }), lines.slice(0, 100), connection(shippingLine()), 'c1'),
      page(header({ taxesIncluded: true }), lines.slice(100), connection(shippingLine())),
    ]);
    await service.reconcileOrder(context, 'gid://shopify/Order/1');
    expect(request.mock.calls.map(([call]) => (call as { variables: object }).variables)).toEqual([{ id: 'gid://shopify/Order/1', first: 100, after: null }, { id: 'gid://shopify/Order/1', first: 100, after: 'c1' }]);
    expect(db.written.line).toHaveLength(150);
    expect(db.written.line.map((row) => (row as { taxLines: unknown }).taxLines)).toEqual(lines.map((l) => (l as { taxLines?: unknown }).taxLines));
  });

  it('keeps importing without a field Shopify rejects', async () => {
    const { service, request } = build([
      new AppError("Shopify GraphQL request failed: Field 'priceAfterAllDiscountsBeforeTaxesSet' doesn't exist on type 'LineItem'", 502, 'SHOPIFY_GRAPHQL_FAILED'),
      page(header({ taxesIncluded: false }), [line({ taxLines: tax('28.00') })], connection(shippingLine())),
    ]);
    await expect(service.reconcileOrder(context, 'gid://shopify/Order/1')).resolves.toMatchObject({ found: true });
    expect(query(request, 1)).not.toContain('priceAfterAllDiscountsBeforeTaxesSet');
    expect(db.written.order[0]).toMatchObject({ taxesIncluded: false });
    expect(db.written.line[0]).toMatchObject({ taxLines: tax('28.00'), priceAfterDiscountsBeforeTax: null });
  });

  it('is unknown when there are more shipping lines than one page', async () => {
    const { service } = build([page(header({ taxesIncluded: true }), [line()], { nodes: [shippingLine()], pageInfo: { hasNextPage: true } })]);
    await service.reconcileOrder(context, 'gid://shopify/Order/1');
    expect(db.written.order[0]).toMatchObject({ currentShippingTaxAmount: null });
  });

  it('waits for every refund before it stores the shipping tax, and does not add the refunded shipping to the stored refund', async () => {
    const order = header({ taxesIncluded: true, refunds: [refundHeader], currentShippingPriceSet: bag('0.00') });
    const { service, saveRefund } = build([
      page(order, [line()], connection(shippingLine())),
      refund(connection({ shippingLine: { id: 'gid://shopify/ShippingLine/1' }, subtotalAmountSet: bag('57.00'), taxAmountSet: bag('7.00') })), transactions,
    ]);
    await service.reconcileOrder(context, 'gid://shopify/Order/1');
    expect(db.written.refundShipping).toEqual([{ shippingSubtotal: '57', shippingTax: '7' }]);
    expect(db.written.order[0]).toMatchObject({ currentShippingTaxAmount: null });
    expect(db.written.shippingTax).toEqual([{ where: { id: 'order-1', storeId: 'store-1' }, data: { currentShippingTaxAmount: '0' } }]);
    // A new key would rewrite every stored refund on the next import.
    expect(saveRefund.mock.calls[0]![2]).not.toHaveProperty('refundShippingLines');
  });

  it('the daily pass reads the shipping of a refund stored before Metrico asked for it', async () => {
    const { service, request } = build([
      { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
      refund(connection({ shippingLine: { id: 'gid://shopify/ShippingLine/1' }, subtotalAmountSet: bag('20.00'), taxAmountSet: bag('0.00') })), transactions,
    ]);
    vi.spyOn(ShopifyOrderRepository.prototype, 'findPendingJourneyOrders').mockResolvedValue([]);
    await service.reconcileUpdatedOrders(context, new Date('2026-12-01T00:00:00Z'));
    expect(query(request, 1)).toContain('subtotalAmountSet');
    expect(db.written.refundShipping).toEqual([{ shippingSubtotal: '20', shippingTax: '0' }]);
  });

  it('leaves the shipping tax unknown when the refund says nothing about shipping', async () => {
    const { service } = build([page(header({ taxesIncluded: true, refunds: [refundHeader] }), [line()], connection(shippingLine())), refund(), transactions]);
    await service.reconcileOrder(context, 'gid://shopify/Order/1');
    expect(db.written.order[0]).toMatchObject({ currentShippingTaxAmount: null });
    expect(db.written.shippingTax).toEqual([]);
  });
});

describe('importing the order history file', () => {
  const child = (row: object, parent = 'gid://shopify/Order/1') => ({ ...row, __parentId: parent });
  const run = (rows: unknown[]) => build([], rows).service.inspectBulkBackfill(context, 'bulk-1');

  it('never takes a shipping line for a line item', async () => {
    const result = await run([header({ taxesIncluded: true }), child(line({ taxLines: tax('28.00') })), child(shippingLine()), child(shippingLine({ id: null, taxLines: [] }))]);
    expect(result).toMatchObject({ breakdown: { orders: 1, lineItems: 1 } });
    expect(db.written.line).toHaveLength(1);
    expect(db.written.order[0]).toMatchObject({ taxesIncluded: true, currentShippingTaxAmount: '7' });
  });

  it('refuses a shipping line of another order', async () => {
    await expect(run([header(), child(shippingLine(), 'gid://shopify/Order/9')])).rejects.toMatchObject({ code: 'SHOPIFY_ORDER_INCONSISTENT' });
  });

  it('knows there is no tax without a shipping charge, and nothing about the tax of a charge without rows', async () => {
    await run([header({ currentShippingPriceSet: bag('0.00') }), child(line()), header({ id: 'gid://shopify/Order/2' })]);
    expect(db.written.order[0]).toMatchObject({ currentShippingTaxAmount: '0' });
    expect(db.written.order[1]).toMatchObject({ currentShippingTaxAmount: null });
  });
});
