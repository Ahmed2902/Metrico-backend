import { prisma } from '../../lib/prisma.js';

/** "Paid up to" days, one per courier or payment company. Metrico-owned: no courier or payment company is told. */
export class WhoOwesWhatRepository {
  async paidUpTo(storeId: string): Promise<Map<string, string>> {
    const rows = await prisma.payoutMark.findMany({ where: { storeId }, select: { party: true, paidUpTo: true } });
    return new Map(rows.map((row) => [row.party, row.paidUpTo]));
  }

  /** Whether an order of this store was ever paid through this company. */
  async hasGateway(storeId: string, gatewayKey: string): Promise<boolean> {
    return (await prisma.orderPaymentGateway.findFirst({ where: { storeId, gatewayKey }, select: { id: true } })) !== null;
  }

  /** Null takes the day away again: the usual payout days count then. */
  async save(storeId: string, userId: string | null, party: string, paidUpTo: string | null): Promise<void> {
    if (paidUpTo === null) {
      await prisma.payoutMark.deleteMany({ where: { storeId, party } });
      return;
    }
    const data = { paidUpTo, updatedByUserId: userId };
    await prisma.payoutMark.upsert({ where: { storeId_party: { storeId, party } }, create: { storeId, party, ...data }, update: data });
  }
}
