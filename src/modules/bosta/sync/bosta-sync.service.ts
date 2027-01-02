import { AppError } from '../../../errors/app-error.js';
import { logger } from '../../../lib/logger.js';
import { decryptSecret, notifyShipmentChanged } from '../../integrations/index.js';
import { apiKeyAuth } from '../bosta.auth.js';
import { BostaApiError, bostaClient, type BostaClient } from '../bosta.client.js';
import { bostaKind, mapBostaState } from '../bosta.status.js';
import { bostaWebhookRepository, type BostaWebhookRepository } from '../webhook/bosta-webhook.repository.js';
import { bostaSyncRepository, type BostaSyncRepository } from './bosta-sync.repository.js';

const RECHECK_AFTER_MS = 6 * 3_600_000;
/** "Sync now" waits for the answer, so it reads less. */
const MANUAL = { open: 25, finished: 25 };
const SCHEDULED = { open: 100, finished: 300 };
/** No further store is started after this, so one run never reaches into the next. */
const RUN_MS = 30 * 60_000;

export type SyncResult = { checked: number; updated: number; unchanged: number; failed: number; stopped?: 'REAUTH' | 'RATE_LIMITED' | 'UNAVAILABLE' };

/**
 * Repairs what webhooks missed. Bosta's webhook does not fire on creation and documents no retries, and there is
 * no GET list route on v2, so Metrico re-reads each shipment it already knows about that is still open and
 * has been silent for a while (Read Only GET `deliveries/business/{trackingNumber}`). A webhook carries no fee, so every shipment
 * is read once more after it ended, for the fee Bosta charged. Shipments Metrico has never heard of
 * cannot be discovered this way: that needs the history import (blocked, see docs/BOSTA_CONNECTION.md).
 */
export class BostaSyncService {
  constructor(
    private readonly repository: BostaSyncRepository = bostaSyncRepository,
    private readonly shipments: Pick<BostaWebhookRepository, 'applyUpdate'> = bostaWebhookRepository,
    private readonly client: Pick<BostaClient, 'getDelivery'> = bostaClient,
  ) {}

  /** The merchant's "Sync now". */
  async syncStore(storeId: string): Promise<SyncResult> {
    const connection = await this.repository.findActiveConnection(storeId);
    if (!connection) throw new AppError('Bosta is not connected', 409, 'NOT_CONNECTED');
    return this.syncConnection(connection, 0, MANUAL);
  }

  /** The scheduled run. One connection failing never stops the others. */
  async syncAll(connectionLimit = 200) {
    const started = Date.now();
    const connections = await this.repository.listActiveConnections(connectionLimit);
    let checked = 0;
    for (const connection of connections) {
      if (Date.now() - started > RUN_MS) break;
      try {
        checked += (await this.syncConnection(connection, RECHECK_AFTER_MS, SCHEDULED)).checked;
      } catch (error) {
        logger.warn({ connectionId: connection.id, message: error instanceof Error ? error.message : 'sync failed' }, 'Bosta sync failed');
      }
    }
    return { connections: connections.length, checked };
  }

  private async syncConnection(
    connection: { id: string; storeId: string; credentialCiphertext: string },
    minSilenceMs: number,
    limit: { open: number; finished: number },
  ): Promise<SyncResult> {
    const auth = apiKeyAuth(decryptSecret(connection.credentialCiphertext));
    await this.repository.fillCurrency(connection.id);
    const candidates = [
      ...(await this.repository.listOpenShipments(connection.id, new Date(Date.now() - minSilenceMs), limit.open)),
      ...(await this.repository.listWithoutFinalFee(connection.id, new Date(), limit.finished)),
    ];
    const result: SyncResult = { checked: 0, updated: 0, unchanged: 0, failed: 0 };

    for (const shipment of candidates) {
      try {
        const delivery = await this.client.getDelivery(auth, shipment.trackingNumber ?? shipment.providerShipmentId);
        // Never put another parcel's state or fee on this one.
        if (delivery.id !== undefined && delivery.id !== shipment.providerShipmentId) throw new BostaApiError('UNEXPECTED');
        result.checked += 1;
        const type = delivery.type ?? shipment.rawType ?? undefined;
        if (delivery.state === undefined || String(delivery.state) === shipment.rawState) {
          // Nothing readable, or nothing new. Either way no history is written.
          await this.repository.markChecked(shipment.id, delivery);
          result.unchanged += 1;
          continue;
        }
        const mapped = mapBostaState(type, delivery.state);
        const applied = await this.shipments.applyUpdate({
          storeId: connection.storeId,
          connectionId: connection.id,
          providerShipmentId: shipment.providerShipmentId,
          trackingNumber: delivery.trackingNumber,
          merchantReference: delivery.businessReference,
          destinationCity: delivery.city,
          destinationZone: delivery.district,
          packageItems: delivery.items,
          orderMentions: delivery.orderMentions,
          rawType: type,
          rawState: String(delivery.state),
          source: 'POLL',
          kind: bostaKind(type),
          status: type ? mapped.status : null,
          // The time Bosta gives when it gives one; otherwise when we saw it, which the history labels as observed.
          occurredAt: delivery.updatedAt ?? new Date(),
          codAmount: delivery.cod,
          fee: delivery.fee,
          deliveryAttempts: delivery.attempts,
          providerCreatedAt: delivery.createdAt,
          providerUpdatedAt: delivery.updatedAt,
          evidence: { mapped: Boolean(type) && mapped.mapped, occurredAtSource: delivery.updatedAt ? 'bosta' : 'observed' },
          raw: {
            _id: shipment.providerShipmentId,
            state: delivery.state,
            ...(type ? { type } : {}),
            ...(delivery.trackingNumber ? { trackingNumber: delivery.trackingNumber } : {}),
            ...(delivery.businessReference ? { businessReference: delivery.businessReference } : {}),
            ...(delivery.cod !== undefined ? { cod: delivery.cod } : {}),
          },
        });
        await notifyShipmentChanged(connection.storeId, applied.shipmentId);
        result.updated += 1;
      } catch (error) {
        const kind = error instanceof BostaApiError ? error.kind : 'UNEXPECTED';
        if (kind === 'INVALID_KEY' || kind === 'FORBIDDEN') {
          await this.repository.markReauthRequired(connection.id);
          result.stopped = 'REAUTH';
          break;
        }
        if (kind === 'RATE_LIMITED' || kind === 'UNAVAILABLE') {
          result.stopped = kind;
          break;
        }
        // One shipment Bosta cannot return must not block the rest; it rejoins the queue behind them.
        await this.repository.markChecked(shipment.id).catch(() => undefined);
        result.failed += 1;
      }
    }
    await this.repository.recordRun(
      connection.id,
      result.stopped === 'REAUTH' ? { ok: false, error: 'Bosta no longer accepts the API key' } : result.stopped ? { ok: false, error: `Sync paused: ${result.stopped}` } : { ok: true },
    );
    return result;
  }
}

export const bostaSyncService = new BostaSyncService();
