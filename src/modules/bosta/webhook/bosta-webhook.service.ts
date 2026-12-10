import { createHash, timingSafeEqual } from 'node:crypto';

import type { Prisma } from '../../../generated/prisma/client.js';
import { AppError } from '../../../errors/app-error.js';
import { logger } from '../../../lib/logger.js';
import { decryptSecret, notifyShipmentChanged } from '../../integrations/index.js';
import { bostaWebhookSchema, type BostaWebhookPayload } from '../bosta.schema.js';
import { bostaKind, mapBostaState } from '../bosta.status.js';
import { bostaWebhookRepository, type BostaWebhookRepository } from './bosta-webhook.repository.js';

/** Bosta documents `timeStamp` in milliseconds; a value that small can only be seconds. */
function occurredAtOf(timeStamp: number): Date {
  return new Date(timeStamp < 100_000_000_000 ? timeStamp * 1000 : timeStamp);
}

function sameSecret(supplied: string, expected: string): boolean {
  // Hash first so both buffers have the same length and the comparison takes constant time.
  const a = createHash('sha256').update(supplied).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Only the fields the contract uses are stored. The body is parsed loosely, so anything else in it
 * (receiver name, phone, address) is dropped here, before it reaches the inbox or the shipment row.
 */
function sanitized(payload: BostaWebhookPayload): Prisma.InputJsonObject {
  const entries: [string, unknown][] = [
    ['_id', payload._id],
    ['trackingNumber', payload.trackingNumber],
    ['state', payload.state],
    ['type', payload.type],
    ['cod', payload.cod],
    ['timeStamp', payload.timeStamp],
    ['isConfirmedDelivery', payload.isConfirmedDelivery],
    ['deliveryPromiseDate', payload.deliveryPromiseDate],
    ['exceptionReason', payload.exceptionReason],
    ['exceptionCode', payload.exceptionCode],
    ['businessReference', payload.businessReference ?? undefined],
    ['numberOfAttempts', payload.numberOfAttempts],
  ];
  return Object.fromEntries(entries.filter(([, v]) => v !== undefined)) as Prisma.InputJsonObject;
}

export class BostaWebhookService {
  constructor(private readonly repository: BostaWebhookRepository = bostaWebhookRepository) {}

  /**
   * Bosta documents no signature, event id or retry policy, so the shared secret in a custom header is
   * the only authentication, and the delivery id is derived from the shipment, state and timestamp.
   * The delivery is stored before it is processed: once this returns, the notification is not lost.
   */
  async receive(input: { token: string; secret: string | undefined; body: unknown }) {
    const connection = await this.repository.findActiveConnectionByToken(input.token);
    if (!connection?.webhookSecretCiphertext) {
      throw new AppError('Webhook not found', 404, 'WEBHOOK_NOT_FOUND');
    }
    if (!input.secret || !sameSecret(input.secret, decryptSecret(connection.webhookSecretCiphertext))) {
      throw new AppError('Invalid webhook credentials', 401, 'WEBHOOK_UNAUTHORIZED');
    }

    const parsed = bostaWebhookSchema.safeParse(input.body);
    if (!parsed.success) throw new AppError('Invalid Bosta webhook body', 400, 'WEBHOOK_INVALID');
    const payload = parsed.data;

    const externalDeliveryId = createHash('sha256')
      .update(`${connection.id}\n${payload._id}\n${payload.state}\n${payload.timeStamp}`)
      .digest('hex');
    const { delivery, duplicate } = await this.repository.createDelivery({
      connectionId: connection.id,
      externalDeliveryId,
      topic: `state.${payload.state}`,
      triggeredAt: occurredAtOf(payload.timeStamp),
      payload: sanitized(payload),
    });

    // Apply now so a status is current as soon as Bosta reports it. A failure here is not an error for
    // Bosta: the stored delivery is retried by `processDue`.
    if (!duplicate) await this.processDue(10);
    return { accepted: true as const, duplicate, deliveryId: delivery.id };
  }

  async processDue(limit = 20) {
    const now = new Date();
    const ids = await this.repository.listDueDeliveryIds(limit, now);
    let claimed = 0;
    let processed = 0;
    let ignored = 0;
    let failed = 0;

    for (const id of ids) {
      if (!(await this.repository.tryClaim(id, now))) continue;
      claimed += 1;
      const delivery = await this.repository.getDelivery(id);
      if (!delivery) continue;
      const connection = delivery.courierConnection;
      if (!connection || connection.status === 'DISCONNECTED' || connection.status === 'UNINSTALLED') {
        await this.repository.markIgnored(id, 'Bosta connection is not active');
        ignored += 1;
        continue;
      }
      try {
        const parsed = bostaWebhookSchema.safeParse(delivery.payload);
        if (!parsed.success) {
          await this.repository.markIgnored(id, 'Stored payload is not a Bosta status change');
          ignored += 1;
          continue;
        }
        const applied = await this.apply(connection.storeId, connection.id, parsed.data);
        await this.repository.markProcessed(id);
        await notifyShipmentChanged(connection.storeId, applied.shipmentId, (error) =>
          logger.warn({ message: error instanceof Error ? error.message : 'observer failed' }, 'Shipment observer failed'),
        );
        processed += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn({ deliveryId: id, message }, 'Bosta webhook processing failed');
        await this.repository.markFailed(id, delivery.attempts, message);
        failed += 1;
      }
    }
    return { claimed, processed, ignored, failed };
  }

  private apply(storeId: string, connectionId: string, payload: BostaWebhookPayload) {
    const rawType = payload.type?.toUpperCase();
    const mapped = mapBostaState(rawType, payload.state);
    return this.repository.applyUpdate({
      storeId,
      connectionId,
      providerShipmentId: payload._id,
      trackingNumber: payload.trackingNumber,
      merchantReference: payload.businessReference?.trim() || undefined,
      rawType,
      rawState: String(payload.state),
      kind: bostaKind(rawType),
      // Without a type the pair cannot be read (the same code means different things per type), so the
      // current status is kept rather than guessed.
      status: rawType ? mapped.status : null,
      occurredAt: occurredAtOf(payload.timeStamp),
      codAmount: payload.cod,
      evidence: Object.fromEntries(
        Object.entries({
          exceptionReason: payload.exceptionReason,
          exceptionCode: payload.exceptionCode,
          numberOfAttempts: payload.numberOfAttempts,
          mapped: Boolean(rawType) && mapped.mapped,
        }).filter(([, v]) => v !== undefined),
      ) as Prisma.InputJsonObject,
      raw: sanitized(payload),
    });
  }
}

export const bostaWebhookService = new BostaWebhookService();
