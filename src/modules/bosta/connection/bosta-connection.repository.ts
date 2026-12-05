import { prisma } from '../../../lib/prisma.js';

const connectionSelect = {
  id: true,
  storeId: true,
  status: true,
  webhookToken: true,
  lastSyncedAt: true,
  settings: true,
  createdAt: true,
  updatedAt: true,
} as const;

export class BostaConnectionRepository {
  async find(storeId: string) {
    const row = await prisma.courierConnection.findUnique({
      where: { storeId_provider: { storeId, provider: 'BOSTA' } },
      select: connectionSelect,
    });
    if (!row) return null;
    const { settings, ...rest } = row;
    const verifiedAt = (settings as { verifiedAt?: string } | null)?.verifiedAt;
    return { ...rest, verifiedAt: verifiedAt ? new Date(verifiedAt) : null };
  }

  /** Connect or reconnect in one write, so a failure never leaves a mix of old and new credentials. */
  upsert(input: {
    storeId: string;
    credentialCiphertext: string;
    webhookToken: string;
    webhookSecretCiphertext: string;
  }) {
    const data = {
      status: 'ACTIVE' as const,
      credentialCiphertext: input.credentialCiphertext,
      webhookToken: input.webhookToken,
      webhookSecretCiphertext: input.webhookSecretCiphertext,
      lastSyncStatus: null,
      lastSyncError: null,
      // The caller only gets here after Bosta accepted the key.
      settings: { verifiedAt: new Date().toISOString() },
    };
    return prisma.courierConnection.upsert({
      where: { storeId_provider: { storeId: input.storeId, provider: 'BOSTA' } },
      create: { storeId: input.storeId, provider: 'BOSTA', ...data },
      update: data,
      select: connectionSelect,
    });
  }

  /** New webhook URL and secret; the old pair stops working at once. */
  async rotateWebhook(storeId: string, input: { webhookToken: string; webhookSecretCiphertext: string }) {
    const result = await prisma.courierConnection.updateMany({
      where: { storeId, provider: 'BOSTA', status: 'ACTIVE' },
      data: input,
    });
    return result.count === 1;
  }

  /**
   * Stop using the connection and erase the credentials. Shipments and events stay: disconnecting
   * keeps history. The unique constraints stay satisfied because the token is cleared, not reused.
   */
  async disconnect(storeId: string) {
    const result = await prisma.courierConnection.updateMany({
      where: { storeId, provider: 'BOSTA' },
      data: {
        status: 'DISCONNECTED',
        credentialCiphertext: '',
        settings: {},
        webhookToken: null,
        webhookSecretCiphertext: null,
      },
    });
    return result.count === 1;
  }
}

export const bostaConnectionRepository = new BostaConnectionRepository();
