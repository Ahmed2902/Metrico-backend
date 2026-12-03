import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import {
  ACTIVE_STATUSES,
  type MetaBetaIdentifierKind,
  type MetaBetaStatus,
} from './meta-beta-access.policy.js';

export interface RequestRow {
  id: string;
  storeId: string;
  identifierKind: string;
  identifierCiphertext: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

const select = {
  id: true,
  storeId: true,
  identifierKind: true,
  identifierCiphertext: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

export class MetaBetaAccessRepository {
  latestForStore(storeId: string): Promise<RequestRow | null> {
    return prisma.metaBetaAccessRequest.findFirst({
      where: { storeId },
      orderBy: { createdAt: 'desc' },
      select,
    });
  }

  /** Creates the request, or updates the store's single active one, with an audit entry. */
  submit(input: {
    storeId: string;
    userId: string;
    kind: MetaBetaIdentifierKind;
    ciphertext: string;
    now: Date;
  }): Promise<{ row: RequestRow; created: boolean } | 'ALREADY_ACCEPTED'> {
    return prisma.$transaction(async (tx) => {
      const active = await tx.metaBetaAccessRequest.findFirst({
        where: { storeId: input.storeId, status: { in: [...ACTIVE_STATUSES] } },
        select,
      });
      if (active?.status === 'ACCEPTED') return 'ALREADY_ACCEPTED' as const;

      if (active) {
        // A changed identifier means any earlier invitation went to someone else: review again.
        const row = await tx.metaBetaAccessRequest.update({
          where: { id: active.id },
          data: {
            identifierKind: input.kind,
            identifierCiphertext: input.ciphertext,
            identifierPurgedAt: null,
            status: 'PENDING',
            consentAt: input.now,
            requestedByUserId: input.userId,
          },
          select,
        });
        if (active.status !== 'PENDING') {
          await tx.metaBetaAccessAudit.create({
            data: {
              requestId: active.id,
              fromStatus: active.status,
              toStatus: 'PENDING',
              actorKind: 'MERCHANT',
              actorUserId: input.userId,
            },
          });
        }
        return { row, created: false };
      }

      const row = await tx.metaBetaAccessRequest.create({
        data: {
          storeId: input.storeId,
          requestedByUserId: input.userId,
          identifierKind: input.kind,
          identifierCiphertext: input.ciphertext,
          consentAt: input.now,
        },
        select,
      });
      await tx.metaBetaAccessAudit.create({
        data: {
          requestId: row.id,
          fromStatus: null,
          toStatus: 'PENDING',
          actorKind: 'MERCHANT',
          actorUserId: input.userId,
        },
      });
      return { row, created: true };
    });
  }

  /** A store that already connected Meta keeps its connection, so it may reconnect. */
  async hasMetaConnection(storeId: string): Promise<boolean> {
    const row = await prisma.metaConnection.findUnique({ where: { storeId }, select: { storeId: true } });
    return row !== null;
  }

  activeForStore(storeId: string): Promise<RequestRow | null> {
    return prisma.metaBetaAccessRequest.findFirst({
      where: { storeId, status: { in: [...ACTIVE_STATUSES] } },
      select,
    });
  }

  listByStatus(statuses: readonly MetaBetaStatus[], limit: number): Promise<RequestRow[]> {
    return prisma.metaBetaAccessRequest.findMany({
      where: { status: { in: [...statuses] } },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select,
    });
  }

  findById(id: string): Promise<RequestRow | null> {
    return prisma.metaBetaAccessRequest.findUnique({ where: { id }, select });
  }

  /**
   * Moves a request to a new status, optionally clearing the identifier, and records the change.
   * The status is part of the where clause so two operators cannot both apply a transition.
   */
  async transition(input: {
    id: string;
    from: MetaBetaStatus;
    to: MetaBetaStatus;
    purgeIdentifier: boolean;
    reason: string | null;
    actorKind: 'MERCHANT' | 'OPERATOR';
    actorUserId: string | null;
    now: Date;
  }): Promise<RequestRow | null> {
    return prisma.$transaction(async (tx) => {
      const result = await tx.metaBetaAccessRequest.updateMany({
        where: { id: input.id, status: input.from },
        data: {
          status: input.to,
          operatorReason: input.reason,
          ...(input.purgeIdentifier
            ? { identifierCiphertext: null, identifierPurgedAt: input.now }
            : {}),
        },
      });
      if (result.count === 0) return null;
      await tx.metaBetaAccessAudit.create({
        data: {
          requestId: input.id,
          fromStatus: input.from,
          toStatus: input.to,
          actorKind: input.actorKind,
          actorUserId: input.actorUserId,
        },
      });
      return tx.metaBetaAccessRequest.findUnique({ where: { id: input.id }, select });
    });
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
