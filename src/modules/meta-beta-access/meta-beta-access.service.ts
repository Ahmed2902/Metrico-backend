import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import { ResendMetaBetaNotifier, type MetaBetaNotifier } from './meta-beta-access.email.js';
import {
  mayStartMetaOAuth,
  merchantMessage,
  META_BETA_STATUSES,
  parseFacebookId,
  resolveAccessMode,
  type AccessMode,
  type MetaBetaStatus,
} from './meta-beta-access.policy.js';
import { MetaBetaAccessRepository, type RequestRow } from './meta-beta-access.repository.js';

export interface MerchantView {
  mode: AccessMode;
  request: {
    status: MetaBetaStatus;
    /** The merchant's own entry, shown back to them so they can spot a typo. */
    facebookId: string | null;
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
    private readonly notifier: MetaBetaNotifier = new ResendMetaBetaNotifier(),
    private readonly mode: () => AccessMode = () =>
      resolveAccessMode(env.META_ACCESS_MODE, env.META_SELF_SERVE_APPROVAL_CONFIRMED),
    private readonly now: () => Date = () => new Date(),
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
      request: {
        status,
        facebookId: row.facebookId,
        message: merchantMessage(status),
        submittedAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      },
      canConnect: mayStartMetaOAuth(mode, status),
    };
  }

  async getForStore(storeId: string): Promise<MerchantView> {
    return this.view(await this.repository.findByStore(storeId));
  }

  /** Throws unless this store may start Meta OAuth under the current access mode. */
  async assertMayStartOAuth(storeId: string): Promise<void> {
    if (this.mode() === 'self_serve') return;
    if (await this.repository.hasMetaConnection(storeId)) return;
    const row = await this.repository.findByStore(storeId);
    if (!mayStartMetaOAuth('manual_beta', row ? asStatus(row.status) : null)) {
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
    input: { facebookId: string; consent: boolean },
  ): Promise<MerchantView> {
    if (this.mode() === 'self_serve') {
      throw new AppError('Meta Ads access requests are closed.', 409, 'META_BETA_CLOSED');
    }
    if (input.consent !== true) {
      throw new AppError('Consent is required to submit a request.', 400, 'CONSENT_REQUIRED');
    }
    const parsed = parseFacebookId(input.facebookId);
    if (!parsed.ok) throw new AppError(parsed.reason, 400, 'INVALID_FACEBOOK_ID');
    // Refuse before saving: a request nobody is told about would sit pending forever.
    if (!this.notifier.isConfigured()) {
      throw new AppError(
        'Requests cannot be sent right now. Please contact support.',
        503,
        'META_BETA_NOTIFY_NOT_CONFIGURED',
      );
    }

    const now = this.now();
    const outcome = await this.repository.submit({
      storeId,
      userId,
      facebookId: parsed.value,
      now,
    });
    if (outcome === 'ALREADY_ACCEPTED') {
      throw new AppError('Access is already confirmed for this store.', 409, 'ALREADY_ACCEPTED');
    }

    const [store, requesterEmail] = await Promise.all([
      this.repository.storeLabel(storeId),
      this.repository.userEmail(userId),
    ]);
    try {
      await this.notifier.notifyRequest({
        requestId: outcome.id,
        facebookId: parsed.value,
        storeId,
        storeName: store?.name ?? 'Unknown store',
        storeDomain: store?.myshopifyDomain ?? storeId,
        requesterEmail,
        submittedAt: outcome.updatedAt,
      });
    } catch {
      // The request is saved, so sending the form again simply retries the email.
      throw new AppError(
        'We saved your request but could not notify our team. Please send it again.',
        502,
        'META_BETA_NOTIFY_FAILED',
      );
    }
    return this.view(outcome);
  }
}

export const metaBetaAccessService = new MetaBetaAccessService(new MetaBetaAccessRepository());
