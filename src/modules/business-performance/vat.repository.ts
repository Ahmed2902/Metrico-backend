import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { VatOrder } from './vat.js';

const PAGE = 1000;
/** Above this the VAT of a month is not split per rate. Its total still is complete. */
export const MAX_VAT_ORDERS = 20_000;
export const MAX_VAT_INVOICES = 5000;

const ORDER = {
  id: true, currencyCode: true, taxesIncluded: true, currentTotalAmount: true, currentTotalTaxAmount: true, currentShippingAmount: true, currentShippingTaxAmount: true,
  _count: { select: { refunds: true } },
  lineItems: {
    select: {
      quantity: true, currentQuantity: true, originalTotal: true, discountedTotal: true, totalDiscount: true, discountAllocations: true, taxLines: true, priceAfterDiscountsBeforeTax: true,
      refundLines: { select: { quantity: true, subtotal: true, tax: true } },
    },
  },
} as const satisfies Prisma.OrderSelect;

/** The same orders as Money and the profit and loss: by the day they were placed, not tests, not cancelled, in the store currency. */
const counted = (storeId: string, currency: string, from: Date, to: Date): Prisma.OrderWhereInput => ({ storeId, currencyCode: currency, cancelledAt: null, isTest: { not: true }, shopifyCreatedAt: { gte: from, lte: to } });

export interface StoredVatInvoice {
  id: string;
  date: string;
  name: string;
  vatAmount: number;
  currencyCode: string;
}
const INVOICE = { id: true, date: true, name: true, vatAmount: true, currencyCode: true } as const;
const toInvoice = (row: Prisma.VatInvoiceGetPayload<{ select: typeof INVOICE }>): StoredVatInvoice => ({ ...row, vatAmount: Number(row.vatAmount) });

export class VatRepository {
  /** Shopify's tax of the orders of a range. `unread`: orders whose tax is not known. */
  async collected(storeId: string, currency: string, from: Date, to: Date) {
    const where = counted(storeId, currency, from, to);
    const [all, unread, otherCurrency] = await Promise.all([
      prisma.order.aggregate({ where, _sum: { currentTotalTaxAmount: true }, _count: { _all: true } }),
      prisma.order.count({ where: { ...where, currentTotalTaxAmount: null } }),
      prisma.order.count({ where: { ...where, currencyCode: { not: currency } } }),
    ]);
    return { vat: Number(all._sum.currentTotalTaxAmount ?? 0), orders: all._count._all, unread, otherCurrency };
  }

  /** The orders with their lines. Null when there are too many to read. */
  async orders(storeId: string, currency: string, from: Date, to: Date): Promise<VatOrder[] | null> {
    const out: VatOrder[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await prisma.order.findMany({ where: counted(storeId, currency, from, to), select: ORDER, orderBy: { id: 'asc' }, take: PAGE, ...(after ? { cursor: { id: after }, skip: 1 } : {}) });
      for (const { _count, lineItems, ...order } of page) out.push({ ...order, refunds: _count.refunds, lines: lineItems });
      if (page.length < PAGE) return out;
      if (out.length >= MAX_VAT_ORDERS) return null;
      after = page.at(-1)!.id;
    }
  }

  async getsVatBack(storeId: string): Promise<boolean | null> {
    return (await prisma.store.findUniqueOrThrow({ where: { id: storeId }, select: { getsVatBack: true } })).getsVatBack;
  }

  async setGetsVatBack(storeId: string, getsVatBack: boolean | null) {
    await prisma.store.update({ where: { id: storeId }, data: { getsVatBack } });
  }

  async invoices(storeId: string, from: string, to: string): Promise<StoredVatInvoice[]> {
    return (await prisma.vatInvoice.findMany({ where: { storeId, voidedAt: null, date: { gte: from, lte: to } }, select: INVOICE, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] })).map(toInvoice);
  }

  /** Null: the store has too many. A repeated request answers the first entry. */
  async addInvoice(storeId: string, userId: string | null, input: Omit<StoredVatInvoice, 'id'> & { clientRequestId: string | null }): Promise<{ invoice: StoredVatInvoice; created: boolean } | null> {
    const earlier = async () => (input.clientRequestId === null ? null : prisma.vatInvoice.findFirst({ where: { storeId, clientRequestId: input.clientRequestId }, select: INVOICE }));
    const first = await earlier();
    if (first) return { invoice: toInvoice(first), created: false };
    if ((await prisma.vatInvoice.count({ where: { storeId, voidedAt: null } })) >= MAX_VAT_INVOICES) return null;
    try {
      return { invoice: toInvoice(await prisma.vatInvoice.create({ data: { storeId, createdByUserId: userId, ...input }, select: INVOICE })), created: true };
    } catch (error) {
      const row = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' ? await earlier() : null;
      if (row) return { invoice: toInvoice(row), created: false };
      throw error;
    }
  }

  /** False: this store has no such entry, or it was removed before. */
  async removeInvoice(storeId: string, userId: string | null, id: string, now: Date): Promise<boolean> {
    return (await prisma.vatInvoice.updateMany({ where: { id, storeId, voidedAt: null }, data: { voidedAt: now, voidedByUserId: userId } })).count > 0;
  }
}
