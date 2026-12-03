import { prisma } from '../../lib/prisma.js';
import type { FlagRow } from './feature-flags.js';

export class FeatureFlagRepository {
  list(storeId: string): Promise<FlagRow[]> {
    return prisma.storeFeatureFlag.findMany({
      where: { storeId },
      select: { key: true, enabled: true },
    });
  }

  /** Writes the flag and its audit entry together; the audit never exists without the change. */
  async set(storeId: string, key: string, enabled: boolean, actorUserId: string | null) {
    return prisma.$transaction(async (tx) => {
      const current = await tx.storeFeatureFlag.findUnique({
        where: { storeId_key: { storeId, key } },
        select: { enabled: true },
      });
      await tx.storeFeatureFlag.upsert({
        where: { storeId_key: { storeId, key } },
        create: { storeId, key, enabled, updatedByUserId: actorUserId },
        update: { enabled, updatedByUserId: actorUserId },
      });
      await tx.storeFeatureFlagAudit.create({
        data: { storeId, key, previous: current?.enabled ?? null, next: enabled, actorUserId },
      });
      return { previous: current?.enabled ?? null, next: enabled };
    });
  }
}
