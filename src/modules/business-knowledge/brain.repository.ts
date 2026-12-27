import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { BrainSection } from './brain.schema.js';

export interface SectionRow {
  section: BrainSection;
  value: unknown;
  version: number;
  updatedAt: Date;
  updatedByUserId: string | null;
}

/** JSON with sorted keys, so Postgres's key order does not make equal values look different. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );

export class BrainConflictError extends Error {
  constructor(readonly currentVersion: number) {
    super('The section changed since it was read');
  }
}

export class BrainRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  async list(storeId: string): Promise<SectionRow[]> {
    const rows = await prisma.businessBrainSection.findMany({ where: { storeId } });
    return rows.map((r) => ({ section: r.section, value: r.value, version: r.version, updatedAt: r.updatedAt, updatedByUserId: r.updatedByUserId }));
  }

  async get(storeId: string, section: BrainSection): Promise<SectionRow | null> {
    const r = await prisma.businessBrainSection.findUnique({ where: { storeId_section: { storeId, section } } });
    return r && { section: r.section, value: r.value, version: r.version, updatedAt: r.updatedAt, updatedByUserId: r.updatedByUserId };
  }

  /**
   * Writes the next version and its history row together. `compute` sees the current row inside the transaction, so a
   * stamped value (note authors) is based on what is really stored. Throws BrainConflictError if the version moved.
   */
  async save(
    storeId: string,
    section: BrainSection,
    userId: string | null,
    expectedVersion: number | undefined,
    compute: (current: SectionRow | null) => unknown,
  ): Promise<{ row: SectionRow; changed: boolean }> {
    try {
      return await prisma.$transaction(async (tx) => {
        const found = await tx.businessBrainSection.findUnique({ where: { storeId_section: { storeId, section } } });
        const currentVersion = found?.version ?? 0;
        if (expectedVersion !== undefined && expectedVersion !== currentVersion) throw new BrainConflictError(currentVersion);
        const current: SectionRow | null = found && { section, value: found.value, version: found.version, updatedAt: found.updatedAt, updatedByUserId: found.updatedByUserId };
        const next = compute(current);
        if (current && canonical(next) === canonical(current.value)) return { row: current, changed: false };
        const version = currentVersion + 1;
        const value = next as Prisma.InputJsonValue;
        let saved;
        if (found) {
          const moved = await tx.businessBrainSection.updateMany({ where: { id: found.id, version: currentVersion }, data: { value, version, updatedByUserId: userId } });
          if (moved.count === 0) throw new BrainConflictError(currentVersion + 1);
          saved = await tx.businessBrainSection.findUniqueOrThrow({ where: { id: found.id } });
        } else {
          saved = await tx.businessBrainSection.create({ data: { storeId, section, value, version, updatedByUserId: userId } });
        }
        await tx.businessBrainHistory.create({
          data: { storeId, section, version, value, previousValue: found ? (found.value as Prisma.InputJsonValue) : Prisma.DbNull, changedByUserId: userId },
        });
        return { row: { section, value: saved.value, version: saved.version, updatedAt: saved.updatedAt, updatedByUserId: saved.updatedByUserId }, changed: true };
      });
    } catch (error) {
      // Two writers creating the first version at once: the loser gets a conflict, not a 500.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new BrainConflictError(1);
      throw error;
    }
  }

  async history(storeId: string, section: BrainSection, limit: number) {
    const rows = await prisma.businessBrainHistory.findMany({ where: { storeId, section }, orderBy: { version: 'desc' }, take: limit });
    // Names are already visible to every member through the team list, so they are shown here too. Null when unknown.
    const names = await this.userNames(rows.flatMap((r) => (r.changedByUserId ? [r.changedByUserId] : [])));
    return rows.map((r) => ({
      version: r.version,
      value: r.value,
      previousValue: r.previousValue,
      changedByUserId: r.changedByUserId,
      changedByName: r.changedByUserId ? (names.get(r.changedByUserId) ?? null) : null,
      changedAt: r.changedAt,
    }));
  }

  /** The variants of these products, for matching findings about one variant to its product. */
  async variantIds(storeId: string, productIds: string[]): Promise<string[]> {
    return (await prisma.productVariant.findMany({ where: { storeId, productId: { in: productIds } }, select: { id: true } })).map((r) => r.id);
  }

  async productsInStore(storeId: string, ids: string[]) {
    if (ids.length === 0) return new Set<string>();
    const rows = await prisma.product.findMany({ where: { storeId, id: { in: ids }, deletedAt: null }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }

  async userNames(ids: string[]): Promise<Map<string, string | null>> {
    const unique = [...new Set(ids)].filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
    if (unique.length === 0) return new Map();
    const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name?.trim() || null]));
  }

  async userName(userId: string): Promise<string | null> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    return user?.name ?? null;
  }
}
