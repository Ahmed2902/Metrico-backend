import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { ResendMetaBetaNotifier, type MetaBetaNotifier } from './meta-beta-access.email.js';
import {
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
    if (!row) return { mode, request: null };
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
    };
  }

  async getForStore(storeId: string): Promise<MerchantView> {
    return this.view(await this.repository.findByStore(storeId));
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
    const now = this.now();
    const outcome = await this.repository.submit({
      storeId,
      userId,
      facebookId: parsed.value,
      now,
    });

    // The request is already saved. A failed email must not turn into an error for the merchant: the
    // owner can still find the row with status PENDING, and the merchant can resend to retry the email.
    try {
      const [store, requesterEmail] = await Promise.all([
        this.repository.storeLabel(storeId),
        this.repository.userEmail(userId),
      ]);
      await this.notifier.notifyRequest({
        requestId: outcome.row.id,
        previousFacebookId: outcome.previousFacebookId,
        facebookId: parsed.value,
        storeId,
        storeName: store?.name ?? 'Unknown store',
        storeDomain: store?.myshopifyDomain ?? storeId,
        requesterEmail,
        submittedAt: outcome.row.updatedAt,
      });
    } catch (error) {
      logger.error(
        { err: error, requestId: outcome.row.id,
        previousFacebookId: outcome.previousFacebookId, storeId, code: 'META_BETA_NOTIFY_FAILED' },
        'Meta beta request saved but the owner email failed',
      );
    }
    return this.view(outcome.row);
  }
}

export const metaBetaAccessService = new MetaBetaAccessService(new MetaBetaAccessRepository());
