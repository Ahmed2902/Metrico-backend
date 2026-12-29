import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { productCostsChanged } from '../costs/index.js';
import type { UnitsOnOrder } from './forecast.model.js';
import { extraCosts, MAX_OPEN_PURCHASES, type PaymentPlan, type PaymentValue, type PurchaseStatus, type StoredPayment, type SupplierTermsValue } from './purchase.model.js';

type Tx = Prisma.TransactionClient;
const num = (value: { toString(): string }) => Number(value.toString());
const numOrNull = (value: { toString(): string } | null) => (value === null ? null : num(value));

const INCLUDE = {
  lines: { orderBy: [{ position: 'asc' as const }, { id: 'asc' as const }] },
  payments: { orderBy: [{ position: 'asc' as const }, { id: 'asc' as const }] },
} satisfies Prisma.StockPurchaseInclude;
type PurchaseRecord = Prisma.StockPurchaseGetPayload<{ include: typeof INCLUDE }>;

const toPurchase = (row: PurchaseRecord) => ({
  id: row.id,
  supplierKey: row.supplierKey,
  supplierName: row.supplierName,
  status: row.status as PurchaseStatus,
  orderDate: row.orderDate,
  expectedArrivalDate: row.expectedArrivalDate,
  receivedDate: row.receivedDate,
  notes: row.notes,
  vatAmount: numOrNull(row.vatAmount),
  freightAmount: numOrNull(row.freightAmount),
  customsAmount: numOrNull(row.customsAmount),
  /** From when its prices are the product cost. Null: it sets none. */
  costsFrom: row.costsFrom,
  currencyCode: row.currencyCode,
  /** The merchant said there is nothing to pay. False with no payments means what is owed is not known. */
  paymentsDeclined: row.paymentsDeclined,
  plan: { leftOut: num(row.paymentsLeftOut), balanceRule: row.balanceDueRule === null ? null : { dueRule: row.balanceDueRule, dueOffsetDays: row.balanceDueDays }, extra: extraCosts({ freightAmount: numOrNull(row.freightAmount), customsAmount: numOrNull(row.customsAmount) }) } as PaymentPlan,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  lines: row.lines.map((l) => ({ variantId: l.variantId, title: l.title, units: l.units, unitCost: numOrNull(l.unitCost) })),
  payments: row.payments.map(
    (p): StoredPayment => ({ id: p.id, label: p.label, dueDate: p.dueDate, amount: num(p.amount), paidDate: p.paidDate, fromTerms: p.fromTerms, dueRule: p.dueRule, dueOffsetDays: p.dueOffsetDays, depositPercent: numOrNull(p.depositPercent) }),
  ),
});
export type PurchaseRow = ReturnType<typeof toPurchase>;
export type PurchaseLineRow = PurchaseRow['lines'][number];

export interface PurchaseHeader {
  supplierKey: string | null;
  supplierName: string | null;
  orderDate: string;
  expectedArrivalDate: string | null;
  notes: string | null;
  vatAmount: number | null;
  freightAmount: number | null;
  customsAmount: number | null;
}
/** Set when an order arrives: from when its prices are the product cost, and the stock there was the evening before. */
export interface PurchaseArrival {
  costsFrom: Date;
  recordedAt: Date;
  stockBefore: ReadonlyMap<string, number>;
}
export interface NewPurchase extends PurchaseHeader {
  clientRequestId: string | null;
  status: PurchaseStatus;
  receivedDate: string | null;
  currencyCode: string;
  createdByUserId: string | null;
  paymentsDeclined: boolean;
  balanceRule: PaymentPlan['balanceRule'];
  lines: PurchaseLineRow[];
  payments: PaymentValue[];
  arrival: PurchaseArrival | null;
}
/** What an edit, a status change or a payment change writes. Lines and payments left out stay as they are. */
export interface PurchaseChange {
  header?: Partial<PurchaseHeader> & { status?: PurchaseStatus; receivedDate?: string | null; paymentsDeclined?: boolean; paymentsLeftOut?: number };
  lines?: PurchaseLineRow[];
  /** New prices by the place of the line. The lines themselves stay. */
  prices?: ReadonlyArray<{ line: number; unitCost: number | null }>;
  arrival?: PurchaseArrival;
  payments?: Array<PaymentValue & { id?: string }>;
}

export interface SupplierSources {
  defaultSupplier: string | null;
  totalVariants: number;
  overrides: Array<{ productId: string | null; variantId: string | null; variantProductId: string | null; supplierName: string }>;
  /** Live variants per product, for the products that name a supplier. */
  variantsByProduct: Map<string, number>;
}

const paymentData = (p: PaymentValue, position: number) => ({
  position, label: p.label, dueDate: p.dueDate, amount: p.amount, paidDate: p.paidDate, fromTerms: p.fromTerms, dueRule: p.dueRule, dueOffsetDays: p.dueOffsetDays, depositPercent: p.depositPercent,
});

/** Purchases, their lines and payments, and supplier terms. Every read and write is scoped by the store. */
export class StockPurchaseRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  // --- supplier terms ---------------------------------------------------------------------------------------------

  async terms(storeId: string): Promise<Map<string, SupplierTermsValue>> {
    const rows = await prisma.supplierTerms.findMany({ where: { storeId }, orderBy: { supplierName: 'asc' } });
    return new Map(rows.map((r) => [r.supplierKey, { supplierName: r.supplierName, depositPercent: num(r.depositPercent), balanceDue: r.balanceDue, balanceDays: r.balanceDays }]));
  }

  async termsFor(storeId: string, supplierKey: string): Promise<SupplierTermsValue | null> {
    const r = await prisma.supplierTerms.findUnique({ where: { storeId_supplierKey: { storeId, supplierKey } } });
    return r ? { supplierName: r.supplierName, depositPercent: num(r.depositPercent), balanceDue: r.balanceDue, balanceDays: r.balanceDays } : null;
  }

  async saveTerms(storeId: string, userId: string | null, supplierKey: string, value: SupplierTermsValue): Promise<SupplierTermsValue> {
    const data = { ...value, updatedByUserId: userId };
    await prisma.supplierTerms.upsert({ where: { storeId_supplierKey: { storeId, supplierKey } }, create: { storeId, supplierKey, ...data }, update: data });
    return value;
  }

  /** Where each variant's supplier comes from, small enough to count without loading every variant. */
  async supplierSources(storeId: string): Promise<SupplierSources> {
    const live = { storeId, deletedAt: null, product: { deletedAt: null } };
    const [store, totalVariants, rows] = await Promise.all([
      prisma.store.findUnique({ where: { id: storeId }, select: { inventoryDefaultSupplier: true } }),
      prisma.productVariant.count({ where: live }),
      prisma.inventoryPlanningOverride.findMany({
        where: { storeId, supplierName: { not: null }, OR: [{ product: { deletedAt: null } }, { variant: { deletedAt: null, product: { deletedAt: null } } }] },
        select: { productId: true, variantId: true, supplierName: true, variant: { select: { productId: true } } },
      }),
    ]);
    const productIds = rows.flatMap((r) => (r.productId ? [r.productId] : []));
    const counts = productIds.length === 0 ? [] : await prisma.productVariant.groupBy({ by: ['productId'], where: { ...live, productId: { in: productIds } }, _count: { _all: true } });
    return {
      defaultSupplier: store?.inventoryDefaultSupplier ?? null,
      totalVariants,
      overrides: rows.map((r) => ({ productId: r.productId, variantId: r.variantId, variantProductId: r.variant?.productId ?? null, supplierName: r.supplierName! })),
      variantsByProduct: new Map(counts.map((c) => [c.productId, c._count._all])),
    };
  }

  // --- purchases --------------------------------------------------------------------------------------------------

  /** The ids among these that belong to the store. A deleted variant still counts: old purchases keep their lines. */
  async ownedVariantIds(storeId: string, variantIds: string[]): Promise<Set<string>> {
    if (variantIds.length === 0) return new Set();
    const rows = await prisma.productVariant.findMany({ where: { storeId, id: { in: variantIds } }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }

  async list(storeId: string, input: { status?: PurchaseStatus | undefined; page: number; limit: number }) {
    const where = { storeId, ...(input.status ? { status: input.status } : {}) };
    const [total, rows] = await Promise.all([
      prisma.stockPurchase.count({ where }),
      prisma.stockPurchase.findMany({ where, include: INCLUDE, orderBy: [{ orderDate: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }], skip: (input.page - 1) * input.limit, take: input.limit }),
    ]);
    return { total, rows: rows.map(toPurchase) };
  }

  async find(storeId: string, id: string): Promise<PurchaseRow | null> {
    const row = await prisma.stockPurchase.findFirst({ where: { id, storeId }, include: INCLUDE });
    return row ? toPurchase(row) : null;
  }

  async findByRequest(storeId: string, clientRequestId: string): Promise<PurchaseRow | null> {
    const row = await prisma.stockPurchase.findFirst({ where: { storeId, clientRequestId }, include: INCLUDE });
    return row ? toPurchase(row) : null;
  }

  /**
   * Creates the purchase with its lines and payments, or answers null when the store has too many open ones. Creates of one
   * store run one after the other, so the count holds and a repeated request finds the first purchase before it is counted.
   * The unique (store, clientRequestId) index is the guarantee: a request that still loses reads the winner after its own
   * transaction has failed and ended.
   */
  async create(storeId: string, input: NewPurchase): Promise<{ row: PurchaseRow; created: boolean } | null> {
    const { lines, payments, balanceRule, arrival, ...rest } = input;
    const header = { ...rest, balanceDueRule: balanceRule?.dueRule ?? null, balanceDueDays: balanceRule?.dueOffsetDays ?? null };
    try {
      const result = await prisma.$transaction(async (tx) => {
        // NO KEY UPDATE: other tables can still insert rows that point at this store.
        await tx.$queryRaw`SELECT "id" FROM "Store" WHERE "id" = ${storeId}::uuid FOR NO KEY UPDATE`;
        if (input.clientRequestId !== null) {
          const existing = await tx.stockPurchase.findFirst({ where: { storeId, clientRequestId: input.clientRequestId }, select: { id: true } });
          if (existing) return { id: existing.id, created: false };
        }
        if ((await tx.stockPurchase.count({ where: { storeId, status: { in: ['PLANNED', 'ORDERED'] } } })) >= MAX_OPEN_PURCHASES) return null;
        const purchase = await tx.stockPurchase.create({ data: { storeId, ...header }, select: { id: true } });
        await this.writeLines(tx, storeId, purchase.id, lines);
        if (payments.length > 0) await tx.stockPurchasePayment.createMany({ data: payments.map((p, i) => ({ storeId, purchaseId: purchase.id, ...paymentData(p, i) })) });
        if (arrival) await this.arrive(tx, storeId, purchase.id, arrival);
        return { id: purchase.id, created: true };
      });
      return result ? { row: (await this.find(storeId, result.id))!, created: result.created } : null;
    } catch (error) {
      if (input.clientRequestId !== null && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const row = await this.findByRequest(storeId, input.clientRequestId);
        if (row) return { row, created: false };
      }
      throw error;
    }
  }

  /**
   * Reads the purchase under a row lock, lets `decide` work out the change from what is really stored, and writes it. Two
   * edits, or an edit and a payment, therefore run one after the other. Null when the purchase is not this store's.
   */
  async change(storeId: string, id: string, decide: (current: PurchaseRow) => PurchaseChange): Promise<PurchaseRow | null> {
    const found = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "StockPurchase" WHERE "id" = ${id}::uuid AND "storeId" = ${storeId}::uuid FOR UPDATE`;
      if (locked.length === 0) return false;
      const current = toPurchase(await tx.stockPurchase.findFirstOrThrow({ where: { id, storeId }, include: INCLUDE }));
      const next = decide(current);
      if (next.lines) {
        await tx.stockPurchaseLine.deleteMany({ where: { storeId, purchaseId: id } });
        await this.writeLines(tx, storeId, id, next.lines);
      }
      if (next.payments) await this.writePayments(tx, storeId, id, next.payments);
      for (const { line, unitCost } of next.prices ?? []) await tx.stockPurchaseLine.updateMany({ where: { storeId, purchaseId: id, position: line }, data: { unitCost } });
      await tx.stockPurchase.updateMany({ where: { id, storeId }, data: { ...next.header, updatedAt: new Date() } });
      if (next.arrival) await this.arrive(tx, storeId, id, next.arrival);
      // Freight, customs, a price or the VAT on the invoice changed after it arrived: so did what its products cost.
      else if (current.costsFrom !== null && (next.prices || ['vatAmount', 'freightAmount', 'customsAmount'].some((key) => key in (next.header ?? {})))) await productCostsChanged(storeId, current.costsFrom, tx);
      return true;
    });
    return found ? this.find(storeId, id) : null;
  }

  private async arrive(tx: Tx, storeId: string, purchaseId: string, arrival: PurchaseArrival) {
    await tx.stockPurchase.updateMany({ where: { id: purchaseId, storeId }, data: { costsFrom: arrival.costsFrom, costsRecordedAt: arrival.recordedAt } });
    for (const [variantId, stockBefore] of arrival.stockBefore) await tx.stockPurchaseLine.updateMany({ where: { storeId, purchaseId, variantId }, data: { stockBefore } });
    await productCostsChanged(storeId, arrival.costsFrom, tx);
  }

  private async writeLines(tx: Tx, storeId: string, purchaseId: string, lines: PurchaseLineRow[]) {
    await tx.stockPurchaseLine.createMany({ data: lines.map((l, position) => ({ storeId, purchaseId, position, variantId: l.variantId, title: l.title, units: l.units, unitCost: l.unitCost })) });
  }

  /** The full list: a payment with an id is updated in place (its id stays), one without is new, one left out goes. */
  private async writePayments(tx: Tx, storeId: string, purchaseId: string, payments: Array<PaymentValue & { id?: string }>) {
    await tx.stockPurchasePayment.deleteMany({ where: { storeId, purchaseId, id: { notIn: payments.flatMap((p) => (p.id ? [p.id] : [])) } } });
    for (const [position, p] of payments.entries()) {
      if (p.id) await tx.stockPurchasePayment.updateMany({ where: { id: p.id, storeId, purchaseId }, data: paymentData(p, position) });
      else await tx.stockPurchasePayment.create({ data: { storeId, purchaseId, ...paymentData(p, position) } });
    }
  }

  // --- reads for the plan, the forecast and the findings ------------------------------------------------------------

  /** Units on planned and ordered purchases, per variant. A variant on none is not in the map. */
  async unitsOnOrder(storeId: string, variantIds: string[]): Promise<Map<string, UnitsOnOrder>> {
    if (variantIds.length === 0) return new Map();
    const rows = await prisma.stockPurchaseLine.findMany({
      where: { storeId, variantId: { in: variantIds }, purchase: { status: { in: ['PLANNED', 'ORDERED'] } } },
      select: { variantId: true, units: true, purchase: { select: { status: true, expectedArrivalDate: true } } },
    });
    const out = new Map<string, UnitsOnOrder>();
    for (const r of rows) {
      const current = out.get(r.variantId!) ?? { ordered: 0, planned: 0, expectedArrivalDate: null };
      if (r.purchase.status === 'PLANNED') current.planned += r.units;
      else {
        current.ordered += r.units;
        const expected = r.purchase.expectedArrivalDate;
        if (expected !== null && (current.expectedArrivalDate === null || expected < current.expectedArrivalDate)) current.expectedArrivalDate = expected;
      }
      out.set(r.variantId!, current);
    }
    return out;
  }

  /** Planned and ordered purchases, and received ones that still have something to pay or whose payments are not known. */
  async outstanding(storeId: string): Promise<PurchaseRow[]> {
    const rows = await prisma.stockPurchase.findMany({
      where: { storeId, OR: [{ status: { in: ['PLANNED', 'ORDERED'] } }, { status: 'RECEIVED', payments: { some: { paidDate: null } } }, { status: 'RECEIVED', paymentsDeclined: false, payments: { none: {} } }] },
      include: INCLUDE,
      orderBy: [{ orderDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toPurchase);
  }

  /** Purchases received in a range of days, for the VAT on their invoices. */
  async touching(storeId: string, from: string, to: string, late: boolean): Promise<PurchaseRow[]> {
    const within = { gte: from, lte: to };
    const rows = await prisma.stockPurchase.findMany({
      where: {
        storeId,
        OR: [
          { status: { not: 'CANCELLED' }, OR: [{ orderDate: within }, { payments: { some: { paidDate: null, dueDate: within } } }] },
          // The deposit on an order that was cancelled later was paid too.
          { payments: { some: { paidDate: within } } },
          ...(late ? [{ status: { in: ['ORDERED' as const, 'RECEIVED' as const] }, payments: { some: { paidDate: null, dueDate: { lt: from }, amount: { gt: 0 } } } }] : []),
        ],
      },
      include: INCLUDE,
      orderBy: [{ orderDate: 'desc' }, { id: 'asc' }],
    });
    return rows.map(toPurchase);
  }

  async received(storeId: string, from: string, to: string): Promise<PurchaseRow[]> {
    const rows = await prisma.stockPurchase.findMany({ where: { storeId, status: 'RECEIVED', receivedDate: { gte: from, lte: to } }, include: INCLUDE, orderBy: [{ receivedDate: 'asc' }, { id: 'asc' }] });
    return rows.map(toPurchase);
  }

  /** Unpaid payments due by a day, on ordered and received purchases. Only what the payment finding shows. */
  async paymentsDue(storeId: string, until: string) {
    const due = { paidDate: null, dueDate: { lte: until }, amount: { gt: 0 } };
    const rows = await prisma.stockPurchase.findMany({
      where: { storeId, status: { in: ['ORDERED', 'RECEIVED'] }, payments: { some: due } },
      select: { id: true, supplierName: true, status: true, orderDate: true, currencyCode: true, payments: { where: due, select: { dueDate: true, amount: true, paidDate: true } } },
    });
    return rows.map((r) => ({ ...r, status: r.status as PurchaseStatus, payments: r.payments.map((p) => ({ ...p, amount: num(p.amount) })) }));
  }

  /** Payments marked paid after one day and up to another, whatever became of the purchase: a deposit on one that was cancelled later was paid too. */
  async paidBetween(storeId: string, after: string, until: string) {
    const rows = await prisma.stockPurchasePayment.findMany({
      where: { storeId, paidDate: { gt: after, lte: until } },
      select: { amount: true, paidDate: true, purchase: { select: { currencyCode: true } } },
    });
    return rows.map((r) => ({ amount: num(r.amount), paidDate: r.paidDate!, currencyCode: r.purchase.currencyCode }));
  }

  async hasAny(storeId: string): Promise<boolean> {
    return (await prisma.stockPurchase.findFirst({ where: { storeId }, select: { id: true } })) !== null;
  }
}
