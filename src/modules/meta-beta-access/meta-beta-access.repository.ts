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
   * including after ACCEPTED, so a merchant can switch to another Facebook account. The previous ID is
   * returned so the owner can see what changed.
   */
  submit(input: {
    storeId: string;
    userId: string;
    facebookId: string;
    now: Date;
  }): Promise<{ row: RequestRow; previousFacebookId: string | null }> {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.metaBetaAccessRequest.findUnique({
        where: { storeId: input.storeId },
        select,
      });
      const data = {
        facebookId: input.facebookId,
        status: 'PENDING',
        consentAt: input.now,
        requestedByUserId: input.userId,
      };
      const row = await tx.metaBetaAccessRequest.upsert({
        where: { storeId: input.storeId },
        create: { storeId: input.storeId, ...data },
        update: data,
        select,
      });
      return { row, previousFacebookId: existing?.facebookId ?? null };
    });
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
