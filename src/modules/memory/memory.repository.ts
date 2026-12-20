import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { MemoryCreateInput, MemoryListInput, MemoryUpdateInput } from './memory.schema.js';

const date = (value: string | null | undefined) => (value === undefined ? undefined : value === null ? null : new Date(`${value}T00:00:00.000Z`));

export class MemoryRepository {
  async list(storeId: string, input: MemoryListInput) {
    const where: Prisma.StoreMemoryWhereInput = {
      storeId,
      ...(input.includeArchived ? {} : { archivedAt: null }),
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.query
        ? {
            OR: [
              { title: { contains: input.query, mode: 'insensitive' } },
              { body: { contains: input.query, mode: 'insensitive' } },
              { relatedLabel: { contains: input.query, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.storeMemory.findMany({ where, orderBy: { createdAt: 'desc' }, skip: input.offset, take: input.limit }),
      prisma.storeMemory.count({ where }),
    ]);
    return { items, total };
  }

  create(storeId: string, input: MemoryCreateInput, actor: { source: 'USER' | 'AI'; userId: string | null; client: string | null }) {
    return prisma.storeMemory.create({
      data: {
        storeId,
        kind: input.kind,
        title: input.title,
        body: input.body,
        source: actor.source,
        sourceClient: actor.client,
        createdByUserId: actor.userId,
        relatedType: input.relatedType,
        relatedId: input.relatedId,
        relatedLabel: input.relatedLabel,
        occurredOn: date(input.occurredOn),
        followUpOn: date(input.followUpOn),
      },
    });
  }

  async update(storeId: string, id: string, input: MemoryUpdateInput) {
    const { archived, occurredOn, followUpOn, ...rest } = input;
    const result = await prisma.storeMemory.updateMany({
      where: { id, storeId },
      data: {
        ...rest,
        ...(occurredOn !== undefined ? { occurredOn: date(occurredOn) } : {}),
        ...(followUpOn !== undefined ? { followUpOn: date(followUpOn) } : {}),
        ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }),
      },
    });
    return result.count === 0 ? null : prisma.storeMemory.findFirst({ where: { id, storeId } });
  }

  async remove(storeId: string, id: string) {
    const result = await prisma.storeMemory.deleteMany({ where: { id, storeId } });
    return result.count > 0;
  }

  counts(storeId: string) {
    return prisma.storeMemory.count({ where: { storeId, archivedAt: null } });
  }
}
