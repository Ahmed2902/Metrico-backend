import { prisma } from '../../../lib/prisma.js';
import { bostaCurrency, FINISHED, type BostaFeeSettings } from '../bosta.fees.js';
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
  feeVat: true,
  feeVatPercent: true,
  codFeeIncluded: true,
  feeCurrencyCode: true,
  store: { select: { currencyCode: true } },
} as const;

export class BostaConnectionRepository {
  async find(storeId: string) {
    const row = await prisma.courierConnection.findUnique({
      where: { storeId_provider: { storeId, provider: 'BOSTA' } },
      select: connectionSelect,
    });
    if (!row) return null;
    const { settings, feeVat, feeVatPercent, codFeeIncluded, feeCurrencyCode, store, ...rest } = row;
    const stored = (settings ?? {}) as { verifiedAt?: string; historyImport?: unknown };
    return {
      ...rest,
      fees: {
        vat: feeVat,
        vatPercent: feeVatPercent === null ? null : Number(feeVatPercent),
        codFeeIncluded,
        /** `currencyCode` is what the merchant said, `currency` what is used. */
        currencyCode: feeCurrencyCode,
        currency: bostaCurrency({ feeCurrencyCode, store }),
      },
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

  /** Finished parcels with and without the fee Bosta charged. */
  async feeCounts(connectionId: string) {
    const where = { courierConnectionId: connectionId, status: { in: FINISHED } };
    const [finished, withFee] = await Promise.all([prisma.courierShipment.count({ where }), prisma.courierShipment.count({ where: { ...where, shippingFeeAmount: { not: null } } })]);
    return { finishedParcels: finished, withFee, withoutFee: finished - withFee };
  }

  /**
   * What the merchant says about Bosta's fees. Bosta names no currency and no separate collection fee, so both columns of its parcels
   * come from here and follow a change. False: Bosta is not connected.
   */
  async saveFees(storeId: string, input: BostaFeeSettings): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const row = await tx.courierConnection.findFirst({ where: { storeId, provider: 'BOSTA', status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } }, select: { id: true, store: { select: { currencyCode: true } } } });
      if (!row) return false;
      await tx.courierConnection.update({ where: { id: row.id }, data: { feeVat: input.vat, feeVatPercent: input.vatPercent, codFeeIncluded: input.codFeeIncluded, feeCurrencyCode: input.currencyCode } });
      const currency = bostaCurrency({ feeCurrencyCode: input.currencyCode, store: row.store });
      const included = input.codFeeIncluded === true;
      await tx.$executeRaw`
        UPDATE "CourierShipment"
        SET "currencyCode" = ${currency}::text,
            "codFeeAmount" = CASE WHEN ${included}::boolean AND "shippingFeeAmount" IS NOT NULL THEN 0 END,
            "updatedAt" = now()
        WHERE "courierConnectionId" = ${row.id}::uuid
          AND ("currencyCode" IS DISTINCT FROM ${currency}::text
            OR "codFeeAmount" IS DISTINCT FROM (CASE WHEN ${included}::boolean AND "shippingFeeAmount" IS NOT NULL THEN 0 END)::numeric)`;
      return true;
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
