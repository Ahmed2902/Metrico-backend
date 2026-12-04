import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

export interface RequestRow {
  id: string;
  storeId: string;
  facebookId: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

const select = {
  id: true,
  storeId: true,
  facebookId: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface StoreLabel {
  name: string;
  myshopifyDomain: string;
}

export class MetaBetaAccessRepository {
  findByStore(storeId: string): Promise<RequestRow | null> {
    return prisma.metaBetaAccessRequest.findUnique({ where: { storeId }, select });
  }

  /**
   * One row per store. Submitting again replaces the Facebook ID and puts the request back to PENDING,
   * unless the owner already accepted it. The owner's manual status change is the only way out of ACCEPTED.
   */
  submit(input: {
    storeId: string;
    userId: string;
    facebookId: string;
    now: Date;
  }): Promise<RequestRow | 'ALREADY_ACCEPTED'> {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.metaBetaAccessRequest.findUnique({
        where: { storeId: input.storeId },
        select,
      });
      if (existing?.status === 'ACCEPTED') return 'ALREADY_ACCEPTED' as const;
      const data = {
        facebookId: input.facebookId,
        status: 'PENDING',
        consentAt: input.now,
        requestedByUserId: input.userId,
      };
      return tx.metaBetaAccessRequest.upsert({
        where: { storeId: input.storeId },
        create: { storeId: input.storeId, ...data },
        update: data,
        select,
      });
    });
  }

  /** A store that already connected Meta keeps its connection, so it may reconnect. */
  async hasMetaConnection(storeId: string): Promise<boolean> {
    const row = await prisma.metaConnection.findUnique({ where: { storeId }, select: { storeId: true } });
    return row !== null;
  }

  storeLabel(storeId: string): Promise<StoreLabel | null> {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { name: true, myshopifyDomain: true },
    });
  }

  async userEmail(userId: string): Promise<string | null> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    return user?.email ?? null;
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
