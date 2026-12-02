import { prisma } from '../../lib/prisma.js';

export class UsageBudgetRepository {
  async storeTimezone(storeId: string): Promise<string | null> {
    const store = await prisma.store.findUnique({
      where: { id: storeId },
      select: { ianaTimezone: true },
    });
    return store?.ianaTimezone ?? null;
  }

  /** Bytes charged today (store-local day), for the whole store and for one integration. */
  async usage(storeId: string, budgetDay: string, provider: string) {
    const rows = await prisma.usageBudgetEntry.groupBy({
      by: ['provider'],
      where: { storeId, budgetDay: new Date(budgetDay) },
      _sum: { bytes: true },
    });
    const total = rows.reduce((sum, r) => sum + Number(r._sum.bytes ?? 0n), 0);
    const own = Number(rows.find((r) => r.provider === provider)?._sum.bytes ?? 0n);
    return { storeBytes: total, integrationBytes: own };
  }

  record(storeId: string, provider: string, budgetDay: string, bytes: number, category: string) {
    return prisma.usageBudgetEntry.create({
      data: { storeId, provider, budgetDay: new Date(budgetDay), bytes: BigInt(bytes), category },
    });
  }

  /** Per-integration usage for today, for sync-health and operations views. */
  async usageByProvider(storeId: string, budgetDay: string) {
    const rows = await prisma.usageBudgetEntry.groupBy({
      by: ['provider'],
      where: { storeId, budgetDay: new Date(budgetDay) },
      _sum: { bytes: true },
    });
    return rows.map((r) => ({ provider: r.provider, bytes: Number(r._sum.bytes ?? 0n) }));
  }
}
