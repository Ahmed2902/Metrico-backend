import { prisma } from '../../../lib/prisma.js';
import { parseHistoryImport, publicHistoryImport } from '../history/bosta-history.state.js';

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
    const stored = (settings ?? {}) as { verifiedAt?: string; historyImport?: unknown };
    return {
      ...rest,
      verifiedAt: stored.verifiedAt ? new Date(stored.verifiedAt) : null,
      historyImport: publicHistoryImport(parseHistoryImport(stored.historyImport)),
    };
  }

  /**
   * Connect or reconnect in one write, so a failure never leaves a mix of old and new credentials. The history
   * import's progress (`settings.historyImport`) is kept: only `verifiedAt` is set.
   */
  async upsert(input: {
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
    };
    // The caller only gets here after Bosta accepted the key.
    const verifiedAt = new Date().toISOString();
    return prisma.$transaction(async (tx) => {
      const row = await tx.courierConnection.upsert({
        where: { storeId_provider: { storeId: input.storeId, provider: 'BOSTA' } },
        create: { storeId: input.storeId, provider: 'BOSTA', ...data, settings: { verifiedAt } },
        update: data,
        select: connectionSelect,
      });
      await tx.$executeRaw`
        UPDATE "CourierConnection"
        SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{verifiedAt}', to_jsonb(${verifiedAt}::text), true)
        WHERE id = ${row.id}::uuid`;
      return row;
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
   * keeps history. The unique constraints stay satisfied because the token is cleared, not reused. Only the
   * import's progress is kept in `settings`, so reconnecting resumes it.
   */
  async disconnect(storeId: string) {
    const result = await prisma.courierConnection.updateMany({
      where: { storeId, provider: 'BOSTA' },
      data: {
        status: 'DISCONNECTED',
        credentialCiphertext: '',
        webhookToken: null,
        webhookSecretCiphertext: null,
      },
    });
    await prisma.$executeRaw`
      UPDATE "CourierConnection"
      SET settings = CASE WHEN settings ? 'historyImport'
            THEN jsonb_build_object('historyImport', settings -> 'historyImport')
            ELSE '{}'::jsonb END
      WHERE "storeId" = ${storeId}::uuid AND provider = 'BOSTA'`;
    return result.count === 1;
  }
}

export const bostaConnectionRepository = new BostaConnectionRepository();
