import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from './prisma.js';

export async function readStoreDataRevision(
  storeId: string,
  db: Pick<Prisma.TransactionClient, '$queryRaw'> = prisma,
): Promise<bigint> {
  const [row] = await db.$queryRaw<
    { revision: bigint }[]
  >`SELECT revision FROM "StoreDataRevision" WHERE "storeId" = ${storeId}::uuid`;
  return row?.revision ?? 0n;
}
