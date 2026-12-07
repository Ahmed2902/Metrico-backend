import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import type { AttributionTouch, OrderAttributionResult, StoredTouch, VersionReason } from './order-attribution.model.js';

export interface OrderForAttribution {
  id: string;
  placedAt: Date;
}

export interface StoredEvidenceVersion {
  id: string;
  version: number;
  reason: string;
  computedAt: Date;
  supersededAt: Date | null;
  result: OrderAttributionResult;
}

const SESSION_SELECT = { id: true, anonymousVisitorId: true } as const;

/** Reads and writes the first-party order attribution evidence (AHM-193). */
export class OrderAttributionRepository {
  async findOrder(storeId: string, orderId: string): Promise<OrderForAttribution | null> {
    const order = await prisma.order.findFirst({ where: { id: orderId, storeId }, select: { id: true, shopifyCreatedAt: true } });
    return order ? { id: order.id, placedAt: order.shopifyCreatedAt } : null;
  }

  /** Visitors of the sessions that were linked to the order. */
  async linkedVisitorIds(storeId: string, orderId: string): Promise<{ sessionIds: string[]; visitorIds: string[] }> {
    const sessions = await prisma.storefrontSession.findMany({ where: { storeId, orderId }, select: SESSION_SELECT });
    return {
      sessionIds: sessions.map((s) => s.id),
      visitorIds: [...new Set(sessions.map((s) => s.anonymousVisitorId).filter((v): v is string => Boolean(v)))],
    };
  }

  /** Every touch of the order's linked sessions and of the same visitors' other sessions inside the window. */
  async touchesFor(storeId: string, input: { sessionIds: string[]; visitorIds: string[]; from: Date; to: Date }): Promise<StoredTouch[]> {
    if (input.sessionIds.length === 0 && input.visitorIds.length === 0) return [];
    const rows = await prisma.storefrontSessionTouch.findMany({
      where: {
        eventAt: { gte: input.from, lte: input.to },
        session: {
          storeId,
          OR: [{ id: { in: input.sessionIds } }, ...(input.visitorIds.length > 0 ? [{ anonymousVisitorId: { in: input.visitorIds } }] : [])],
        },
      },
      orderBy: [{ eventAt: 'asc' }, { sessionId: 'asc' }, { ordinal: 'asc' }],
      take: 500,
    });
    return rows.map((row) => ({ ...row, eventAt: row.eventAt }));
  }

  /** Orders that were linked to a visitor's sessions and placed in `[from, to]`: the ones a late touch could change. */
  async linkedOrdersOfVisitor(storeId: string, visitorId: string, from: Date, to: Date, limit = 25): Promise<OrderForAttribution[]> {
    const sessions = await prisma.storefrontSession.findMany({
      where: { storeId, anonymousVisitorId: visitorId, orderId: { not: null } },
      select: { orderId: true },
      take: 200,
    });
    const orderIds = [...new Set(sessions.map((s) => s.orderId).filter((id): id is string => Boolean(id)))];
    if (orderIds.length === 0) return [];
    const orders = await prisma.order.findMany({
      where: { storeId, id: { in: orderIds }, shopifyCreatedAt: { gte: from, lte: to } },
      select: { id: true, shopifyCreatedAt: true },
      orderBy: { shopifyCreatedAt: 'desc' },
      take: limit,
    });
    return orders.map((order) => ({ id: order.id, placedAt: order.shopifyCreatedAt }));
  }

  async latestVersion(storeId: string, orderId: string): Promise<StoredEvidenceVersion | null> {
    const row = await prisma.orderAttributionEvidence.findFirst({ where: { storeId, orderId }, orderBy: { version: 'desc' } });
    return row ? toVersion(row) : null;
  }

  async versions(storeId: string, orderId: string): Promise<StoredEvidenceVersion[]> {
    const rows = await prisma.orderAttributionEvidence.findMany({ where: { storeId, orderId }, orderBy: { version: 'asc' } });
    return rows.map(toVersion);
  }

  /**
   * Writes the next version and marks the previous one superseded, in one transaction. The unique (orderId, version)
   * key means two writers racing for the same version cannot both win: the loser gets `null` and does nothing.
   */
  async appendVersion(storeId: string, orderId: string, expectedPrevious: number, result: OrderAttributionResult, reason: VersionReason, now: Date): Promise<StoredEvidenceVersion | null> {
    try {
      return await prisma.$transaction(async (tx) => {
        if (expectedPrevious > 0) {
          await tx.orderAttributionEvidence.updateMany({ where: { storeId, orderId, version: expectedPrevious, supersededAt: null }, data: { supersededAt: now } });
        }
        const row = await tx.orderAttributionEvidence.create({
          data: {
            storeId,
            orderId,
            version: expectedPrevious + 1,
            source: result.source,
            model: result.model,
            modelVersion: result.modelVersion,
            lookbackDays: result.lookbackDays,
            reason,
            orderPlacedAt: new Date(result.orderPlacedAt),
            computedAt: now,
            state: result.state,
            channel: result.channel,
            provider: result.provider,
            paid: result.paid,
            basis: result.basis,
            touchCount: result.touches.length,
            winningIndex: result.winningIndex,
            touches: result.touches as unknown as Prisma.InputJsonValue,
            inputHash: result.inputHash,
          },
        });
        return toVersion(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return null;
      throw error;
    }
  }
}

function toVersion(row: {
  id: string; version: number; reason: string; computedAt: Date; supersededAt: Date | null;
  source: string; model: string; modelVersion: number; lookbackDays: number; orderPlacedAt: Date; state: string;
  channel: string | null; provider: string | null; paid: boolean | null; basis: string | null; winningIndex: number | null; touches: unknown; inputHash: string;
}): StoredEvidenceVersion {
  return {
    id: row.id,
    version: row.version,
    reason: row.reason,
    computedAt: row.computedAt,
    supersededAt: row.supersededAt,
    result: {
      model: row.model as OrderAttributionResult['model'],
      modelVersion: row.modelVersion,
      source: row.source as OrderAttributionResult['source'],
      lookbackDays: row.lookbackDays,
      orderPlacedAt: row.orderPlacedAt.toISOString(),
      state: row.state as OrderAttributionResult['state'],
      channel: row.channel,
      provider: row.provider,
      paid: row.paid,
      basis: row.basis,
      touches: row.touches as AttributionTouch[],
      winningIndex: row.winningIndex,
      inputHash: row.inputHash,
    },
  };
}
