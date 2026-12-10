import { prisma } from '../../lib/prisma.js';

const select = { id: true, storeId: true, ownerUserId: true, name: true, area: true, visibility: true, params: true, createdAt: true, updatedAt: true } as const;

export class SavedViewRepository {
  /** Team views and the person's own personal views. Other people's personal views are never selected. */
  listVisible(storeId: string, userId: string, area?: string) {
    return prisma.savedView.findMany({
      where: { storeId, ...(area ? { area } : {}), OR: [{ visibility: 'TEAM' }, { ownerUserId: userId }] },
      orderBy: [{ visibility: 'asc' }, { name: 'asc' }],
      select,
    });
  }

  /** A view the person is allowed to see, or null. A personal view of someone else is the same as no view. */
  findVisible(storeId: string, userId: string, id: string) {
    return prisma.savedView.findFirst({ where: { id, storeId, OR: [{ visibility: 'TEAM' }, { ownerUserId: userId }] }, select });
  }

  countScope(storeId: string, userId: string, visibility: 'PERSONAL' | 'TEAM') {
    return prisma.savedView.count({ where: { storeId, visibility, ...(visibility === 'PERSONAL' ? { ownerUserId: userId } : {}) } });
  }

  /** Same name in the same place, ignoring case: a person's own personal views, or the store's team views. */
  nameTaken(storeId: string, userId: string, visibility: 'PERSONAL' | 'TEAM', area: string, name: string, exceptId?: string) {
    return prisma.savedView.count({
      where: {
        storeId, area, visibility, name: { equals: name, mode: 'insensitive' },
        ...(visibility === 'PERSONAL' ? { ownerUserId: userId } : {}),
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
    });
  }

  create(data: { storeId: string; ownerUserId: string; name: string; area: string; visibility: 'PERSONAL' | 'TEAM'; params: object }) {
    return prisma.savedView.create({ data, select });
  }

  update(id: string, data: { name?: string; params?: object; visibility?: 'PERSONAL' | 'TEAM' }) {
    return prisma.savedView.update({ where: { id }, data, select });
  }

  delete(id: string) {
    return prisma.savedView.delete({ where: { id } });
  }
}
