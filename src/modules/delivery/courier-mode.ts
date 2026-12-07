import { prisma } from '../../lib/prisma.js';

export type CourierMode = 'none' | 'bosta';

/**
 * The one place that says whether a store has a courier. Every domain reads it from here and never derives it
 * again (AHM-203). `bosta` while the connection exists and is not disconnected: a key Bosta stopped accepting
 * (REAUTH_REQUIRED) still has a courier, its data just is not being repaired. Disconnecting returns the store to
 * `none`; shipments and history are kept either way.
 */
export class CourierModeService {
  async get(storeId: string): Promise<CourierMode> {
    const connected = await prisma.courierConnection.count({
      where: { storeId, provider: 'BOSTA', status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } },
    });
    return connected > 0 ? 'bosta' : 'none';
  }
}

export const courierModeService = new CourierModeService();
