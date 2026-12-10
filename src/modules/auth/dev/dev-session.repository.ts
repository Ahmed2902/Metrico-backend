import { prisma } from '../../../lib/prisma.js';

const candidateSelect = {
  id: true,
  memberships: {
    select: {
      userId: true,
      role: true,
      user: { select: { id: true, email: true, name: true } },
    },
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

export const devSessionRepository = {
  findStoreById(id: string) {
    return prisma.store.findUnique({ where: { id }, select: candidateSelect });
  },
  findMostRecentStoreWithMembership() {
    return prisma.store.findFirst({
      where: { memberships: { some: {} } },
      select: candidateSelect,
      orderBy: { updatedAt: 'desc' },
    });
  },
};
