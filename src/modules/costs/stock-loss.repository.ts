import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { StockLossCreateInput } from './stock-loss.schema.js';

const num = (value: { toString(): string }) => Number(value.toString());
const include = { variant: { select: { title: true, productId: true, product: { select: { title: true } } } } } as const;
type StockLossRecord = NonNullable<Awaited<ReturnType<typeof findRecord>>>;
const findRecord = (storeId: string, id: string) => prisma.stockLoss.findFirst({ where: { id, storeId }, include });

/** A product without variants has one that is called "Default Title". */
const named = (title: string | null) => (title && title !== 'Default Title' && title !== 'Default' ? ` · ${title}` : '');

const toLoss = (row: StockLossRecord) => ({
  id: row.id,
  date: row.date,
  variantId: row.variantId,
  productId: row.variant.productId,
  title: `${row.variant.product.title}${named(row.variant.title)}`,
  units: row.units,
  reason: row.reason,
  unitCost: num(row.unitCost),
  costTyped: row.costTyped,
  currencyCode: row.currencyCode,
  notes: row.notes,
  createdAt: row.createdAt,
  voidedAt: row.voidedAt,
});
export type StockLossRow = ReturnType<typeof toLoss>;

export class StockLossRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  async variant(storeId: string, variantId: string): Promise<{ id: string; productId: string } | null> {
    return prisma.productVariant.findFirst({ where: { id: variantId, storeId }, select: { id: true, productId: true } });
  }

  async between(storeId: string, from: string, to: string): Promise<StockLossRow[]> {
    const rows = await prisma.stockLoss.findMany({ where: { storeId, voidedAt: null, date: { gte: from, lte: to } }, include, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] });
    return rows.map(toLoss);
  }

  async find(storeId: string, id: string): Promise<StockLossRow | null> {
    const row = await findRecord(storeId, id);
    return row && toLoss(row);
  }

  async findByRequest(storeId: string, clientRequestId: string): Promise<StockLossRow | null> {
    const row = await prisma.stockLoss.findUnique({ where: { storeId_clientRequestId: { storeId, clientRequestId } }, include });
    return row && toLoss(row);
  }

  /** The same request twice gives the row of the first. */
  async create(storeId: string, userId: string | null, input: Omit<StockLossCreateInput, 'unitCost'> & { unitCost: number; costTyped: boolean; currencyCode: string }): Promise<StockLossRow> {
    try {
      return toLoss(await prisma.stockLoss.create({ data: { ...input, clientRequestId: input.clientRequestId ?? null, notes: input.notes || null, storeId, createdByUserId: userId }, include }));
    } catch (error) {
      const first = input.clientRequestId && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' ? await this.findByRequest(storeId, input.clientRequestId) : null;
      if (first) return first;
      throw error;
    }
  }

  async remove(storeId: string, id: string, userId: string | null, at: Date): Promise<void> {
    await prisma.stockLoss.updateMany({ where: { id, storeId, voidedAt: null }, data: { voidedAt: at, voidedByUserId: userId } });
  }
}
