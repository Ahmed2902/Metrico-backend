import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import { decryptSecret, encryptSecret } from '../integrations/integration.utils.js';
import {
  canTransition,
  isTerminal,
  mayStartMetaOAuth,
  merchantCanWithdraw,
  merchantMessage,
  META_BETA_STATUSES,
  OPERATOR_INSTRUCTIONS,
  parseIdentifier,
  resolveAccessMode,
  shouldPurgeIdentifier,
  type AccessMode,
  type MetaBetaStatus,
} from './meta-beta-access.policy.js';
import {
  isUniqueViolation,
  MetaBetaAccessRepository,
  type RequestRow,
} from './meta-beta-access.repository.js';

const OPERATOR_QUEUE_STATUSES: readonly MetaBetaStatus[] = ['PENDING', 'INVITATION_SENT'];
const OPERATOR_QUEUE_LIMIT = 200;

export interface MerchantView {
  mode: AccessMode;
  request: {
    status: MetaBetaStatus;
    identifierKind: string;
    message: string;
    submittedAt: string;
    updatedAt: string;
  } | null;
  /** True only when the merchant may start the existing Meta OAuth flow now. */
  canConnect: boolean;
}

function asStatus(value: string): MetaBetaStatus {
  if (!(META_BETA_STATUSES as readonly string[]).includes(value)) {
    throw new AppError('Unknown request status', 500, 'META_BETA_STATUS_UNKNOWN');
  }
  return value as MetaBetaStatus;
}

export class MetaBetaAccessService {
  constructor(
    private readonly repository: MetaBetaAccessRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly mode: () => AccessMode = () =>
      resolveAccessMode(env.META_ACCESS_MODE, env.META_SELF_SERVE_APPROVAL_CONFIRMED),
  ) {}

  currentMode(): AccessMode {
    return this.mode();
  }

  private view(row: RequestRow | null): MerchantView {
    const mode = this.mode();
    if (!row) return { mode, request: null, canConnect: mayStartMetaOAuth(mode, null) };
    const status = asStatus(row.status);
    return {
      mode,
      // The identifier and operator notes are never returned to the merchant.
      request: {
        status,
        identifierKind: row.identifierKind,
        message: merchantMessage(status),
        submittedAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      },
      canConnect: mayStartMetaOAuth(mode, status),
    };
  }

  async getForStore(storeId: string): Promise<MerchantView> {
    return this.view(await this.repository.latestForStore(storeId));
  }

  /** Throws unless this store may start Meta OAuth under the current access mode. */
  async assertMayStartOAuth(storeId: string): Promise<void> {
    if (this.mode() === 'self_serve') return;
    if (await this.repository.hasMetaConnection(storeId)) return;
    const active = await this.repository.activeForStore(storeId);
    if (!mayStartMetaOAuth('manual_beta', active ? asStatus(active.status) : null)) {
      throw new AppError(
        'Meta Ads is in invite-only beta. Request access first.',
        403,
        'META_BETA_ACCESS_REQUIRED',
      );
    }
  }

  async submit(
    storeId: string,
    userId: string,
    input: { identifier: string; consent: boolean },
  ): Promise<MerchantView> {
    if (this.mode() === 'self_serve') {
      throw new AppError('Meta Ads access requests are closed.', 409, 'META_BETA_CLOSED');
    }
    if (input.consent !== true) {
      throw new AppError('Consent is required to submit a request.', 400, 'CONSENT_REQUIRED');
    }
    const parsed = parseIdentifier(input.identifier);
    if (!parsed.ok) throw new AppError(parsed.reason, 400, 'INVALID_IDENTIFIER');

    let outcome;
    try {
      outcome = await this.repository.submit({
        storeId,
        userId,
        kind: parsed.kind,
        ciphertext: encryptSecret(parsed.value),
        now: this.now(),
      });
    } catch (error) {
      // Two simultaneous submissions hit the one-active-request index; the second can simply retry.
      if (isUniqueViolation(error)) {
        throw new AppError('A request is already open for this store.', 409, 'REQUEST_ALREADY_OPEN');
      }
      throw error;
    }
    if (outcome === 'ALREADY_ACCEPTED') {
      throw new AppError('Access is already confirmed for this store.', 409, 'ALREADY_ACCEPTED');
    }
    return this.view(outcome.row);
  }

  async withdraw(storeId: string, userId: string): Promise<MerchantView> {
    const active = await this.repository.activeForStore(storeId);
    if (!active) throw new AppError('No open request to withdraw.', 404, 'REQUEST_NOT_FOUND');
    const status = asStatus(active.status);
    if (!merchantCanWithdraw(status)) {
      throw new AppError('This request can no longer be withdrawn.', 409, 'CANNOT_WITHDRAW');
    }
    const row = await this.repository.transition({
      id: active.id,
      from: status,
      to: 'WITHDRAWN',
      purgeIdentifier: true,
      reason: null,
      actorKind: 'MERCHANT',
      actorUserId: userId,
      now: this.now(),
    });
    if (!row) throw new AppError('The request changed. Reload and try again.', 409, 'REQUEST_CHANGED');
    return this.view(row);
  }

  /** Cross-tenant queue for platform operators only. The decrypted identifier appears only here. */
  async operatorQueue() {
    const rows = await this.repository.listByStatus(OPERATOR_QUEUE_STATUSES, OPERATOR_QUEUE_LIMIT);
    return {
      instructions: OPERATOR_INSTRUCTIONS,
      requests: rows.map((row) => ({
        id: row.id,
        storeId: row.storeId,
        status: asStatus(row.status),
        identifierKind: row.identifierKind,
        identifier: row.identifierCiphertext ? decryptSecret(row.identifierCiphertext) : null,
        submittedAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
    };
  }

  async operatorSetStatus(
    id: string,
    to: MetaBetaStatus,
    reason: string | null,
    operatorUserId: string,
  ) {
    const current = await this.repository.findById(id);
    if (!current) throw new AppError('Request not found', 404, 'REQUEST_NOT_FOUND');
    const from = asStatus(current.status);
    if (isTerminal(from) || !canTransition(from, to)) {
      throw new AppError(`Cannot move a ${from} request to ${to}.`, 409, 'INVALID_TRANSITION');
    }
    const row = await this.repository.transition({
      id,
      from,
      to,
      purgeIdentifier: shouldPurgeIdentifier(to),
      reason,
      actorKind: 'OPERATOR',
      actorUserId: operatorUserId,
      now: this.now(),
    });
    if (!row) throw new AppError('The request changed. Reload and try again.', 409, 'REQUEST_CHANGED');
    return { id: row.id, storeId: row.storeId, status: asStatus(row.status) };
  }
}

export const metaBetaAccessService = new MetaBetaAccessService(new MetaBetaAccessRepository());
