import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { adVatRates, AD_VAT_SELECT } from '../costs/index.js';
import type { AdCompany, FeeCompany, VatCompany, VatOrder } from './vat.js';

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

const IDS = 5000;
/** The parts of a list of orders, or the whole range when there is no list (`MoneyService.saleIds`). */
const parts = (ids: string[] | null): Array<string[] | null> => (ids === null ? [null] : Array.from({ length: Math.ceil(ids.length / IDS) }, (_, i) => ids.slice(i * IDS, (i + 1) * IDS)));
const listed = (storeId: string, currency: string, ids: string[]): Prisma.OrderWhereInput => ({ storeId, currencyCode: currency, id: { in: ids } });

/** The same orders as Money and the profit and loss without a courier: by the day they were placed, not tests, not cancelled, in the store currency. */
const counted = (storeId: string, currency: string, from: Date, to: Date): Prisma.OrderWhereInput => ({ storeId, currencyCode: currency, cancelledAt: null, isTest: { not: true }, shopifyCreatedAt: { gte: from, lte: to } });

export interface StoredVatInvoice {
  id: string;
  date: string;
  name: string;
  vatAmount: number;
  currencyCode: string;
  covers: VatCompany | null;
}
const INVOICE = { id: true, date: true, name: true, vatAmount: true, currencyCode: true, covers: true } as const;
const toInvoice = (row: Prisma.VatInvoiceGetPayload<{ select: typeof INVOICE }>): StoredVatInvoice => ({ ...row, vatAmount: Number(row.vatAmount), covers: row.covers as VatCompany | null });

const amount = (value: Prisma.Decimal | null | undefined) => Number(value ?? 0);
export interface StoredFees {
  company: FeeCompany;
  currencyCode: string | null;
  bills: number;
  /** Bills with a fee, and what those add up to. */
  known: number;
  fee: number;
  /** Null: the VAT follows from what the merchant said about the courier's fees. */
  vat: { known: number; amount: number } | null;
}

export class VatRepository {
  /** Which companies that take their fee themselves this store ever used. */
  async feeCompanies(storeId: string): Promise<{ courier: { feeVat: 'NONE' | 'INSIDE' | 'ON_TOP' | null; feeVatPercent: number | null; codFeeIncluded: boolean | null } | null; gateways: number }> {
    const [courier, gateways] = await Promise.all([
      prisma.courierConnection.findUnique({ where: { storeId_provider: { storeId, provider: 'BOSTA' } }, select: { feeVat: true, feeVatPercent: true, codFeeIncluded: true } }),
      prisma.paymentGatewayConnection.count({ where: { storeId } }),
    ]);
    return { courier: courier && { ...courier, feeVatPercent: courier.feeVatPercent === null ? null : Number(courier.feeVatPercent) }, gateways };
  }

  /** Fees of the parcels that ended in the range (the day Bosta bills them) and of the card payments made in it, per currency. */
  async fees(storeId: string, from: Date, to: Date): Promise<StoredFees[]> {
    const parcels: Prisma.CourierShipmentWhereInput = { storeId, provider: 'BOSTA', status: { in: ['DELIVERED', 'DELIVERY_FAILED', 'RETURNED'] }, successorShipmentId: null, statusOccurredAt: { gte: from, lte: to } };
    const [courier, noCodFee, gateways] = await Promise.all([
      prisma.courierShipment.groupBy({ by: ['currencyCode'], where: parcels, _count: { _all: true, shippingFeeAmount: true }, _sum: { shippingFeeAmount: true, codFeeAmount: true } }),
      // Cash was collected and what Bosta takes for that is not known: the fee of the parcel is not complete.
      prisma.courierShipment.groupBy({ by: ['currencyCode'], where: { ...parcels, status: 'DELIVERED', codAmount: { gt: 0 }, shippingFeeAmount: { not: null }, codFeeAmount: null }, _count: { _all: true } }),
      prisma.paymentGatewayTransaction.groupBy({ by: ['provider', 'currencyCode'], where: { storeId, status: 'PAID', matchStatus: 'MATCHED', occurredAt: { gte: from, lte: to } }, _count: { _all: true, feeAmount: true, feeVatAmount: true }, _sum: { feeAmount: true, feeVatAmount: true } }),
    ]);
    const incomplete = new Map(noCodFee.map((r) => [r.currencyCode, r._count._all]));
    return [
      ...courier.map((r): StoredFees => ({ company: 'BOSTA', currencyCode: r.currencyCode, bills: r._count._all, known: r._count.shippingFeeAmount - (incomplete.get(r.currencyCode) ?? 0), fee: amount(r._sum.shippingFeeAmount) + amount(r._sum.codFeeAmount), vat: null })),
      ...gateways.map((r): StoredFees => ({ company: r.provider, currencyCode: r.currencyCode, bills: r._count._all, known: r._count.feeAmount, fee: amount(r._sum.feeAmount), vat: { known: r._count.feeVatAmount, amount: amount(r._sum.feeVatAmount) } })),
    ];
  }

  /** Shopify's tax of the orders of a range, or of these orders. `unread`: orders whose tax is not known. */
  async collected(storeId: string, currency: string, from: Date, to: Date, ids: string[] | null) {
    const sum = { vat: 0, orders: 0, unread: 0, otherCurrency: 0 };
    for (const part of parts(ids)) {
      const one = await this.collectedOf(part === null ? counted(storeId, currency, from, to) : listed(storeId, currency, part), currency);
      for (const key of ['vat', 'orders', 'unread', 'otherCurrency'] as const) sum[key] += one[key];
    }
    return sum;
  }

  private async collectedOf(where: Prisma.OrderWhereInput, currency: string) {
    const [all, unread, otherCurrency] = await Promise.all([
      prisma.order.aggregate({ where, _sum: { currentTotalTaxAmount: true }, _count: { _all: true } }),
      prisma.order.count({ where: { ...where, currentTotalTaxAmount: null } }),
      prisma.order.count({ where: { ...where, currencyCode: { not: currency } } }),
    ]);
    return { vat: Number(all._sum.currentTotalTaxAmount ?? 0), orders: all._count._all, unread, otherCurrency };
  }

  /** The orders with their lines. Null when there are too many to read. */
  async orders(storeId: string, currency: string, from: Date, to: Date, ids: string[] | null): Promise<VatOrder[] | null> {
    const out: VatOrder[] = [];
    for (const part of parts(ids)) {
      const where = part === null ? counted(storeId, currency, from, to) : listed(storeId, currency, part);
      let after: string | undefined;
      for (;;) {
        const page = await prisma.order.findMany({ where, select: ORDER, orderBy: { id: 'asc' }, take: PAGE, ...(after ? { cursor: { id: after }, skip: 1 } : {}) });
        for (const { _count, lineItems, ...order } of page) out.push({ ...order, refunds: _count.refunds, lines: lineItems });
        if (page.length < PAGE) break;
        if (out.length >= MAX_VAT_ORDERS) return null;
        after = page.at(-1)!.id;
      }
    }
    return out;
  }

  async getsVatBack(storeId: string): Promise<boolean | null> {
    return (await prisma.store.findUniqueOrThrow({ where: { id: storeId }, select: { getsVatBack: true } })).getsVatBack;
  }

  async setGetsVatBack(storeId: string, getsVatBack: boolean | null) {
    await prisma.store.update({ where: { id: storeId }, data: { getsVatBack } });
  }

  /** The VAT each ad platform adds to its bill, as the merchant said it. */
  async adVat(storeId: string) {
    return adVatRates(await prisma.store.findUniqueOrThrow({ where: { id: storeId }, select: AD_VAT_SELECT }));
  }

  /** Null: not said any more. */
  async setAdVat(storeId: string, provider: AdCompany, percent: number | null) {
    if (percent === null) await prisma.adBillVat.deleteMany({ where: { storeId, provider } });
    else await prisma.adBillVat.upsert({ where: { storeId_provider: { storeId, provider } }, create: { storeId, provider, percent }, update: { percent } });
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
