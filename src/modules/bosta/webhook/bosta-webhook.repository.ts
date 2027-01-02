import type {
  Prisma,
  ShipmentKind,
  ShipmentStatus,
} from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { bostaCurrency, FINISHED } from '../bosta.fees.js';

const MAX_ATTEMPTS = 5;
const STALE_PROCESSING_MS = 5 * 60_000;

export type ShipmentUpdate = {
  storeId: string;
  connectionId: string;
  providerShipmentId: string;
  trackingNumber?: string;
  merchantReference?: string;
  /** Place names from the delivery API. The webhook body has none. */
  destinationCity?: string;
  destinationZone?: string;
  /** Clues for a suggested order, from the delivery API only. */
  packageItems?: number;
  orderMentions?: string[];
  rawType?: string;
  rawState: string;
  source?: 'WEBHOOK' | 'POLL' | 'IMPORT';
  kind: ShipmentKind;
  /** `null`: keep the status the shipment already has (Bosta's archive marker). */
  status: ShipmentStatus | null;
  occurredAt: Date;
  codAmount?: number;
  /** Bosta's fee, when this update carries one. A webhook never does. */
  fee?: number;
  deliveryAttempts?: number;
  providerCreatedAt?: Date;
  providerUpdatedAt?: Date;
  evidence: Prisma.InputJsonObject;
  raw: Prisma.InputJsonObject;
};

/** Columns of a fee Bosta reported. No fee in the answer changes nothing: a fee already known stays. */
export function feeColumns(fee: number | undefined, finished: boolean, now: Date, codFeeIncluded: boolean | null) {
  // Bosta has not priced a parcel that is still on its way when it says 0.
  if (fee === undefined || (fee === 0 && !finished)) return {};
  return { shippingFeeAmount: fee, feeFinal: finished, ...(finished ? { feeCheckedAt: now } : {}), ...(codFeeIncluded ? { codFeeAmount: 0 } : {}) };
}

export class BostaWebhookRepository {
  findActiveConnectionByToken(token: string) {
    return prisma.courierConnection.findFirst({
      // A key that stopped working (REAUTH_REQUIRED) does not stop webhooks: they never use the key.
      where: { webhookToken: token, provider: 'BOSTA', status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } },
      select: { id: true, storeId: true, webhookSecretCiphertext: true },
    });
  }

  async createDelivery(input: {
    connectionId: string;
    externalDeliveryId: string;
    topic: string;
    triggeredAt: Date;
    payload: Prisma.InputJsonObject;
  }) {
    const key = {
      provider_externalDeliveryId: {
        provider: 'BOSTA' as const,
        externalDeliveryId: input.externalDeliveryId,
      },
    };
    const existing = await prisma.webhookDelivery.findUnique({ where: key });
    if (existing) return { delivery: existing, duplicate: true };
    try {
      const delivery = await prisma.webhookDelivery.create({
        data: {
          provider: 'BOSTA',
          externalDeliveryId: input.externalDeliveryId,
          courierConnectionId: input.connectionId,
          topic: input.topic,
          triggeredAt: input.triggeredAt,
          status: 'QUEUED',
          nextAttemptAt: new Date(),
          payload: input.payload,
        },
      });
      return { delivery, duplicate: false };
    } catch (error) {
      const raced = await prisma.webhookDelivery.findUnique({ where: key });
      if (raced) return { delivery: raced, duplicate: true };
      throw error;
    }
  }

  private dueWhere(now: Date, staleBefore: Date): Prisma.WebhookDeliveryWhereInput {
    return {
      provider: 'BOSTA',
      attempts: { lt: MAX_ATTEMPTS },
      OR: [
        { status: 'QUEUED', nextAttemptAt: { lte: now } },
        { status: 'FAILED', nextAttemptAt: { lte: now } },
        { status: 'PROCESSING', processingStartedAt: { lte: staleBefore } },
      ],
    };
  }

  async listDueDeliveryIds(limit: number, now: Date): Promise<string[]> {
    const rows = await prisma.webhookDelivery.findMany({
      where: this.dueWhere(now, new Date(now.getTime() - STALE_PROCESSING_MS)),
      orderBy: [{ triggeredAt: 'asc' }, { receivedAt: 'asc' }],
      select: { id: true },
      take: limit,
    });
    return rows.map((row) => row.id);
  }

  async tryClaim(id: string, now: Date): Promise<boolean> {
    const result = await prisma.webhookDelivery.updateMany({
      where: { id, ...this.dueWhere(now, new Date(now.getTime() - STALE_PROCESSING_MS)) },
      data: {
        status: 'PROCESSING',
        processingStartedAt: now,
        nextAttemptAt: null,
        lastError: null,
        attempts: { increment: 1 },
      },
    });
    return result.count === 1;
  }

  getDelivery(id: string) {
    return prisma.webhookDelivery.findUnique({
      where: { id },
      select: {
        id: true,
        payload: true,
        attempts: true,
        courierConnection: { select: { id: true, storeId: true, status: true } },
      },
    });
  }

  markProcessed(id: string) {
    return prisma.webhookDelivery.update({
      where: { id },
      data: {
        status: 'PROCESSED',
        processedAt: new Date(),
        processingStartedAt: null,
        nextAttemptAt: null,
        lastError: null,
      },
    });
  }

  markIgnored(id: string, reason: string) {
    return prisma.webhookDelivery.update({
      where: { id },
      data: {
        status: 'IGNORED',
        processedAt: new Date(),
        processingStartedAt: null,
        nextAttemptAt: null,
        lastError: reason.slice(0, 4000),
      },
    });
  }

  markFailed(id: string, attempts: number, message: string) {
    const terminal = attempts >= MAX_ATTEMPTS;
    const delaySeconds = Math.min(300, 5 * 2 ** Math.max(0, attempts - 1));
    return prisma.webhookDelivery.update({
      where: { id },
      data: {
        status: 'FAILED',
        processingStartedAt: null,
        nextAttemptAt: terminal ? null : new Date(Date.now() + delaySeconds * 1000),
        lastError: message.slice(0, 4000),
      },
    });
  }

  /**
   * One transaction per state change: the shipment row and its history event move together, so a
   * crash never leaves a status without its event. Only the latest `occurredAt` may change the
   * current status (SHP-11); an older notification still lands in history. The history key makes a
   * replay add nothing (SHP-09).
   */
  applyUpdate(update: ShipmentUpdate) {
    return prisma.$transaction(async (tx) => {
      const where = {
        storeId_provider_providerShipmentId: {
          storeId: update.storeId,
          provider: 'BOSTA' as const,
          providerShipmentId: update.providerShipmentId,
        },
      };
      const existing = await tx.courierShipment.findUnique({ where });
      const now = new Date();
      const isLatest = !existing?.statusOccurredAt || update.occurredAt >= existing.statusOccurredAt;
      const known = update.kind !== 'UNKNOWN';
      const connection = await tx.courierConnection.findUniqueOrThrow({ where: { id: update.connectionId }, select: { feeCurrencyCode: true, codFeeIncluded: true, store: { select: { currencyCode: true } } } });
      const money = (finished: boolean) => ({
        currencyCode: bostaCurrency(connection),
        ...feeColumns(update.fee, finished, now, connection.codFeeIncluded),
        ...(update.packageItems !== undefined ? { packageItems: update.packageItems } : {}),
        ...(update.orderMentions?.length ? { orderMentions: update.orderMentions } : {}),
        ...(update.deliveryAttempts !== undefined ? { deliveryAttempts: update.deliveryAttempts } : {}),
        ...(update.providerCreatedAt ? { providerCreatedAt: update.providerCreatedAt } : {}),
        ...(update.providerUpdatedAt ? { providerUpdatedAt: update.providerUpdatedAt } : {}),
      });

      let shipmentId: string;
      let status: ShipmentStatus;
      if (!existing) {
        status = update.status ?? 'UNKNOWN';
        const created = await tx.courierShipment.create({
          data: {
            storeId: update.storeId,
            courierConnectionId: update.connectionId,
            provider: 'BOSTA',
            providerShipmentId: update.providerShipmentId,
            trackingNumber: update.trackingNumber,
            merchantReference: update.merchantReference,
            destinationCity: update.destinationCity,
            destinationZone: update.destinationZone,
            kind: update.kind,
            rawType: update.rawType,
            status,
            rawState: update.rawState,
            statusOccurredAt: update.occurredAt,
            codAmount: update.codAmount,
            ...money(FINISHED.includes(status)),
            raw: update.raw,
            lastSeenAt: now,
          },
          select: { id: true },
        });
        shipmentId = created.id;
      } else {
        shipmentId = existing.id;
        status = isLatest && update.status ? update.status : existing.status;
        await tx.courierShipment.update({
          where: { id: existing.id },
          data: {
            lastSeenAt: now,
            // The fee read for an earlier status is not the final one.
            ...(status !== existing.status ? { feeFinal: false, feeCheckedAt: null } : {}),
            ...money(FINISHED.includes(status)),
            // Identifying fields fill gaps and never blank out a value already known.
            trackingNumber: existing.trackingNumber ?? update.trackingNumber,
            merchantReference: existing.merchantReference ?? update.merchantReference,
            destinationCity: existing.destinationCity ?? update.destinationCity,
            destinationZone: existing.destinationZone ?? update.destinationZone,
            ...(known && existing.kind === 'UNKNOWN' ? { kind: update.kind } : {}),
            ...(update.rawType && !existing.rawType ? { rawType: update.rawType } : {}),
            ...(isLatest
              ? {
                  status,
                  rawState: update.rawState,
                  statusOccurredAt: update.occurredAt,
                  ...(update.codAmount !== undefined ? { codAmount: update.codAmount } : {}),
                  raw: update.raw,
                }
              : {}),
          },
        });
      }

      await tx.courierShipmentEvent.createMany({
        data: [
          {
            storeId: update.storeId,
            shipmentId,
            occurredAt: update.occurredAt,
            rawType: update.rawType ?? '',
            rawState: update.rawState,
            status,
            source: update.source ?? 'WEBHOOK',
            evidence: update.evidence,
          },
        ],
        skipDuplicates: true,
      });
      await tx.courierConnection.update({
        where: { id: update.connectionId },
        data: { lastSyncedAt: now, lastSyncStatus: 'SUCCEEDED', lastSyncError: null },
      });
      return { shipmentId, status };
    });
  }
}

export const bostaWebhookRepository = new BostaWebhookRepository();
