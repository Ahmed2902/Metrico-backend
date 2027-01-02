import { AppError } from '../../../errors/app-error.js';
import { logger } from '../../../lib/logger.js';
import { decryptSecret, notifyShipmentChanged } from '../../integrations/index.js';
import { budgetPauseResumeAt, usageBudgetService } from '../../usage-budget/index.js';
import { apiKeyAuth, type BostaAuth } from '../bosta.auth.js';
import { BostaApiError, bostaClient, type BostaClient, type BostaDelivery } from '../bosta.client.js';
import { bostaKind, mapBostaState } from '../bosta.status.js';
import { bostaWebhookRepository, type BostaWebhookRepository } from '../webhook/bosta-webhook.repository.js';
import { bostaHistoryRepository, type BostaHistoryRepository, type DueConnection } from './bosta-history.repository.js';
import { publicHistoryImport, type HistoryImportState, type PublicHistoryImport } from './bosta-history.state.js';

const PAGE_SIZE = 50;
const LEASE_MS = 5 * 60_000;
/** A page of 50 shipments is well under this; it only has to be a fair reservation for the daily budget. */
const ESTIMATED_PAGE_BYTES = 150_000;
const DEFAULT_MONTHS = 12;
const MAX_MONTHS = 36;
/** Pages read when the merchant presses Start (so they see movement) and per connection per scheduled run. */
const START_PAGES = 5;
const SCHEDULED_PAGES = 40;
const PROVIDER_PAUSE_MS = 15 * 60_000;
const FAILURE_PAUSE_MS = 30 * 60_000;
const MAX_FAILURES = 3;
/** Re-read a day before the last sync, so a shipment that changed around the disconnect is not missed. */
const GAP_MARGIN_MS = 24 * 3_600_000;
const MIN_GAP_MS = 3_600_000;
const DAY_MS = 86_400_000;

type Client = Pick<BostaClient, 'searchDeliveries' | 'validateKey'>;
type Budget = Pick<typeof usageBudgetService, 'assertAdmitted' | 'record'>;

const iso = (date: Date) => date.toISOString();

/**
 * Brings shipments Metrico never heard about into the courier history, using Bosta's search (the only way to
 * list past shipments; its exact request is Unconfirmed until AHM-204). It reads page by page, saves its place
 * after every page, waits when the daily provider budget is spent instead of failing, and says
 * UNSUPPORTED rather than "complete" if Bosta will not answer the search. Shipments already known are updated
 * through the same path as webhooks, so an import can never create a duplicate.
 */
export class BostaHistoryImportService {
  constructor(
    private readonly repository: BostaHistoryRepository = bostaHistoryRepository,
    private readonly shipments: Pick<BostaWebhookRepository, 'applyUpdate'> = bostaWebhookRepository,
    private readonly client: Client = bostaClient,
    private readonly budget: Budget = usageBudgetService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async progress(storeId: string): Promise<PublicHistoryImport | null> {
    const connection = await this.repository.find(storeId);
    return publicHistoryImport(connection?.historyImport ?? null);
  }

  /** The merchant's "Import history" (or "Continue"). Reads a few pages now; the scheduled run carries on. */
  async start(storeId: string, options: { months?: number } = {}): Promise<PublicHistoryImport | null> {
    const connection = await this.repository.find(storeId);
    if (!connection || connection.status !== 'ACTIVE') throw new AppError('Bosta is not connected', 409, 'NOT_CONNECTED');

    const existing = connection.historyImport;
    if (!existing || existing.status === 'COMPLETED' || existing.status === 'STOPPED' || existing.status === 'FAILED' || existing.status === 'UNSUPPORTED') {
      const months = Math.min(MAX_MONTHS, Math.max(1, Math.floor(options.months ?? DEFAULT_MONTHS)));
      const to = this.now();
      // A stopped or failed import keeps its place; a finished or unsupported one starts again (known shipments just update).
      if (existing && (existing.status === 'STOPPED' || existing.status === 'FAILED')) {
        await this.repository.write(connection.id, { ...existing, status: 'RUNNING', failures: 0, error: undefined, pausedUntil: undefined, pauseReason: undefined, updatedAt: iso(to) });
      } else {
        await this.repository.write(connection.id, this.newState('HISTORY', new Date(to.getTime() - months * 30 * DAY_MS), to));
      }
    }
    // A paused import that is still waiting is left alone by runConnection; "Continue" is not an error.
    await this.runConnection(connection, START_PAGES);
    return this.progress(storeId);
  }

  /**
   * Called after a key was accepted. First connection: start the history. Reconnection: fetch what happened while
   * disconnected, and resume a history that was stopped. Never throws; the connection is already saved.
   */
  async onConnected(storeId: string, previousLastSyncedAt: Date | null): Promise<void> {
    try {
      const connection = await this.repository.find(storeId);
      if (!connection) return;
      const existing = connection.historyImport;
      const now = this.now();
      const gapFrom = previousLastSyncedAt ? new Date(previousLastSyncedAt.getTime() - GAP_MARGIN_MS) : null;
      const hasGap = gapFrom !== null && now.getTime() - previousLastSyncedAt!.getTime() >= MIN_GAP_MS;

      if (!existing) {
        await this.repository.write(connection.id, this.newState('HISTORY', new Date(now.getTime() - DEFAULT_MONTHS * 30 * DAY_MS), now));
      } else if (existing.status === 'RUNNING' || existing.status === 'PAUSED') {
        if (hasGap && !existing.queuedGapFrom) await this.repository.write(connection.id, { ...existing, queuedGapFrom: iso(gapFrom), updatedAt: iso(now) });
        return;
      } else if (existing.status === 'STOPPED') {
        // Resume where it stopped, then cover the time that passed.
        await this.repository.write(connection.id, {
          ...existing,
          status: 'RUNNING',
          failures: 0,
          error: undefined,
          queuedGapFrom: hasGap ? iso(gapFrom) : undefined,
          updatedAt: iso(now),
        });
      } else if (hasGap) {
        // Finished, failed or unsupported before: a new key may behave differently, so try the gap once.
        await this.repository.write(connection.id, this.newState('GAP', gapFrom, now));
      } else {
        return;
      }
      // Best effort and not awaited: connecting must never wait for, or fail because of, the import.
      void this.runConnection({ ...connection, id: connection.id }, START_PAGES).catch((error: unknown) => {
        logger.warn({ connectionId: connection.id, message: error instanceof Error ? error.message : 'import failed' }, 'Bosta history import failed');
      });
    } catch (error) {
      logger.warn({ message: error instanceof Error ? error.message : 'import setup failed' }, 'Bosta history import could not start');
    }
  }

  /** Disconnecting stops a running import but keeps its place, so reconnecting resumes it. */
  async onDisconnected(storeId: string): Promise<void> {
    const connection = await this.repository.find(storeId);
    const existing = connection?.historyImport;
    if (!connection || !existing || (existing.status !== 'RUNNING' && existing.status !== 'PAUSED')) return;
    await this.repository.write(connection.id, { ...existing, status: 'STOPPED', leaseUntil: undefined, pausedUntil: undefined, pauseReason: undefined, updatedAt: iso(this.now()) });
  }

  /** The scheduled run. One connection failing never stops the others. */
  async runDue(connectionLimit = 10): Promise<{ connections: number }> {
    const due = await this.repository.listDue(connectionLimit);
    for (const connection of due) {
      try {
        await this.runConnection(connection, SCHEDULED_PAGES);
      } catch (error) {
        logger.warn({ connectionId: connection.id, message: error instanceof Error ? error.message : 'import failed' }, 'Bosta history import failed');
      }
    }
    return { connections: due.length };
  }

  private newState(kind: HistoryImportState['kind'], from: Date, to: Date): HistoryImportState {
    const stamp = iso(this.now());
    return { kind, status: 'RUNNING', from: iso(from), to: iso(to), nextPage: 0, imported: 0, skipped: 0, pages: 0, startedAt: stamp, updatedAt: stamp, failures: 0 };
  }

  private async runConnection(connection: DueConnection, maxPages: number): Promise<void> {
    const leaseUntil = new Date(this.now().getTime() + LEASE_MS);
    if (!(await this.repository.acquireLease(connection.id, leaseUntil))) return;
    const current = await this.repository.find(connection.storeId);
    let state = current?.historyImport;
    if (!current || !state || (state.status !== 'RUNNING' && state.status !== 'PAUSED')) {
      await this.repository.releaseLease(connection.id);
      return;
    }
    // A wait for the budget or for Bosta is honoured whoever asks (the merchant's "Continue" included).
    if (state.status === 'PAUSED' && state.pausedUntil && new Date(state.pausedUntil).getTime() > this.now().getTime()) {
      await this.repository.releaseLease(connection.id);
      return;
    }
    const auth = apiKeyAuth(decryptSecret(current.credentialCiphertext));
    state = { ...state, status: 'RUNNING', pausedUntil: undefined, pauseReason: undefined, leaseUntil: iso(leaseUntil) };

    try {
      for (let page = 0; page < maxPages; page += 1) {
        try {
          await this.budget.assertAdmitted(connection.storeId, 'BOSTA', ESTIMATED_PAGE_BYTES);
        } catch (error) {
          const resumeAt = budgetPauseResumeAt(error);
          if (!resumeAt) throw error;
          // Out of budget for today is a wait, not a failure: nothing is lost and nothing is counted against the import.
          state = { ...state, status: 'PAUSED', pauseReason: 'BUDGET', pausedUntil: iso(resumeAt) };
          return;
        }

        let result: Awaited<ReturnType<Client['searchDeliveries']>>;
        try {
          result = await this.client.searchDeliveries(auth, { page: state.nextPage, limit: PAGE_SIZE, from: new Date(state.from), to: new Date(state.to) });
        } catch (error) {
          state = await this.onSearchError(connection, state, await this.refusal(auth, error));
          return;
        }
        await this.budget.record(connection.storeId, 'BOSTA', new Uint8Array(result.bytes)).catch(() => undefined);
        // Bosta documents no paging. The same full page twice means it ignores the page number, and the rest cannot be read.
        const firstId = result.deliveries[0]?.id;
        if (result.returned >= PAGE_SIZE && firstId !== undefined && firstId === state.lastPageFirstId) {
          state = { ...state, status: 'UNSUPPORTED', error: 'Bosta answered the same page again', updatedAt: iso(this.now()) };
          return;
        }

        let imported = 0;
        let skipped = 0;
        try {
          for (const delivery of result.deliveries) {
            if (await this.apply(connection, delivery)) imported += 1;
            else skipped += 1;
          }
        } catch (error) {
          // A write that failed halfway through a page: the page is not saved, so it is read again later. Shipments
          // already written are updated in place, never duplicated. Counts as a failure so it cannot loop forever.
          logger.warn({ connectionId: connection.id, message: error instanceof Error ? error.message : 'apply failed' }, 'Bosta history import could not save a page');
          state = await this.onSearchError(connection, state, new BostaApiError('UNEXPECTED'));
          return;
        }
        // Items Bosta returned that could not be read at all still count as skipped, so the totals add up.
        skipped += result.returned - result.deliveries.length;
        state = {
          ...state,
          nextPage: state.nextPage + 1,
          lastPageFirstId: firstId,
          pages: state.pages + 1,
          imported: state.imported + imported,
          skipped: state.skipped + skipped,
          failures: 0,
          error: undefined,
          updatedAt: iso(this.now()),
          leaseUntil: iso(new Date(this.now().getTime() + LEASE_MS)),
        };
        if (result.returned < PAGE_SIZE) {
          state = this.complete(state);
          return;
        }
        // The page is saved before the next is asked for, so a restart resumes here and never rereads it.
        await this.repository.write(connection.id, state);
      }
    } finally {
      await this.repository.write(connection.id, { ...state, leaseUntil: undefined, updatedAt: iso(this.now()) });
    }
  }

  /** The end of a window. A gap that was waiting behind it starts now. */
  private complete(state: HistoryImportState): HistoryImportState {
    const now = this.now();
    if (state.queuedGapFrom) {
      return { ...this.newState('GAP', new Date(state.queuedGapFrom), now), imported: state.imported, skipped: state.skipped, pages: state.pages, startedAt: state.startedAt };
    }
    return { ...state, status: 'COMPLETED', completedAt: iso(now), updatedAt: iso(now), pausedUntil: undefined, pauseReason: undefined };
  }

  /**
   * The search is a POST, which a Read Only key may not do. If Bosta answers that with "wrong key", the key is asked
   * about once more on a plain read, so a good connection is not turned into "create a new key".
   */
  private async refusal(auth: BostaAuth, error: unknown): Promise<unknown> {
    if (!(error instanceof BostaApiError) || error.kind !== 'INVALID_KEY') return error;
    try {
      await this.client.validateKey(auth);
      return new BostaApiError('FORBIDDEN', error.status);
    } catch (check) {
      return check;
    }
  }

  private async onSearchError(connection: DueConnection, state: HistoryImportState, error: unknown): Promise<HistoryImportState> {
    const kind = error instanceof BostaApiError ? error.kind : 'UNEXPECTED';
    const stamp = iso(this.now());
    if (kind === 'INVALID_KEY') {
      await this.repository.markReauthRequired(connection.id);
      return { ...state, status: 'STOPPED', error: 'Bosta no longer accepts the API key', updatedAt: stamp };
    }
    if (kind === 'FORBIDDEN' || kind === 'NOT_FOUND') {
      // Bosta will not list past shipments for this key. Say so; never present a partial import as complete.
      return { ...state, status: 'UNSUPPORTED', error: 'Bosta did not allow listing past shipments with this key', updatedAt: stamp };
    }
    if (kind === 'RATE_LIMITED' || kind === 'UNAVAILABLE') {
      return { ...state, status: 'PAUSED', pauseReason: 'PROVIDER', pausedUntil: iso(new Date(this.now().getTime() + PROVIDER_PAUSE_MS)), updatedAt: stamp };
    }
    const failures = state.failures + 1;
    if (failures >= MAX_FAILURES) {
      return { ...state, status: 'FAILED', failures, error: 'Bosta answered in a way Metrico did not expect', updatedAt: stamp };
    }
    return { ...state, status: 'PAUSED', pauseReason: 'PROVIDER', pausedUntil: iso(new Date(this.now().getTime() + FAILURE_PAUSE_MS)), failures, updatedAt: stamp };
  }

  /** Same mapping as the poll service. Returns false for a shipment with no readable state: nothing is invented. */
  private async apply(connection: DueConnection, delivery: BostaDelivery): Promise<boolean> {
    if (!delivery.id || delivery.state === undefined) return false;
    const type = delivery.type;
    const mapped = mapBostaState(type, delivery.state);
    const occurredAt = delivery.updatedAt ?? delivery.createdAt ?? this.now();
    const applied = await this.shipments.applyUpdate({
      storeId: connection.storeId,
      connectionId: connection.id,
      providerShipmentId: delivery.id,
      trackingNumber: delivery.trackingNumber,
      merchantReference: delivery.businessReference,
      destinationCity: delivery.city,
      destinationZone: delivery.district,
      packageItems: delivery.items,
      orderMentions: delivery.orderMentions,
      rawType: type,
      rawState: String(delivery.state),
      source: 'IMPORT',
      kind: bostaKind(type),
      status: type ? mapped.status : null,
      occurredAt,
      codAmount: delivery.cod,
      fee: delivery.fee,
      deliveryAttempts: delivery.attempts,
      providerCreatedAt: delivery.createdAt,
      providerUpdatedAt: delivery.updatedAt,
      evidence: { mapped: Boolean(type) && mapped.mapped, occurredAtSource: delivery.updatedAt ? 'bosta' : delivery.createdAt ? 'bosta-created' : 'observed' },
      raw: {
        _id: delivery.id,
        state: delivery.state,
        ...(type ? { type } : {}),
        ...(delivery.trackingNumber ? { trackingNumber: delivery.trackingNumber } : {}),
        ...(delivery.businessReference ? { businessReference: delivery.businessReference } : {}),
        ...(delivery.cod !== undefined ? { cod: delivery.cod } : {}),
      },
    });
    await notifyShipmentChanged(connection.storeId, applied.shipmentId);
    return true;
  }
}

export const bostaHistoryImportService = new BostaHistoryImportService();
