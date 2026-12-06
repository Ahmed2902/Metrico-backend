import { prisma } from '../../lib/prisma.js';

export class ExportRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true, ianaTimezone: true } });
  }
}
