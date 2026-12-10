import { randomBytes } from 'node:crypto';

import { bostaWebhookUrl } from '../../../config/public-urls.js';
import { AppError } from '../../../errors/app-error.js';
import { featureFlagService } from '../../feature-flags/index.js';
import { encryptSecret } from '../../integrations/index.js';
import { apiKeyAuth } from '../bosta.auth.js';
import { BostaApiError, bostaClient, type BostaClient } from '../bosta.client.js';
import { bostaHistoryImportService, type BostaHistoryImportService } from '../history/bosta-history-import.service.js';
import {
  bostaConnectionRepository,
  type BostaConnectionRepository,
} from './bosta-connection.repository.js';

/** The header the merchant adds in the Bosta dashboard ("Authorization Key" with a custom name). */
export const BOSTA_WEBHOOK_HEADER = 'x-metrico-webhook-key';

type Flags = Pick<typeof featureFlagService, 'isEnabled'>;

function newWebhookCredentials() {
  const token = randomBytes(24).toString('base64url');
  const secret = randomBytes(32).toString('base64url');
  return { token, secret, secretCiphertext: encryptSecret(secret) };
}

function webhookSetup(token: string, secret?: string) {
  return {
    url: bostaWebhookUrl(token),
    headerName: BOSTA_WEBHOOK_HEADER,
    // Shown once, when it is created. Bosta keeps its own copy; Metrico stores only the encrypted value.
    ...(secret ? { headerValue: secret } : {}),
  };
}

export class BostaConnectionService {
  constructor(
    private readonly repository: BostaConnectionRepository = bostaConnectionRepository,
    private readonly flags: Flags = featureFlagService,
    private readonly client: Pick<BostaClient, 'validateKey'> = bostaClient,
    private readonly importer: Pick<BostaHistoryImportService, 'onConnected' | 'onDisconnected'> = bostaHistoryImportService,
  ) {}

  /** Asks Bosta (one Read Only GET) whether it accepts the key. Never repeats the key or Bosta's reply. */
  private async validate(apiKey: string) {
    try {
      await this.client.validateKey(apiKeyAuth(apiKey));
    } catch (error) {
      const kind = error instanceof BostaApiError ? error.kind : 'UNEXPECTED';
      if (kind === 'INVALID_KEY') {
        throw new AppError(
          'Bosta did not accept this API key. Check that you copied the whole key, and that it has not been disabled or deleted.',
          422,
          'BOSTA_KEY_INVALID',
        );
      }
      if (kind === 'FORBIDDEN') {
        throw new AppError(
          'This API key is not allowed to read your Bosta data. Create a new key with the Read Only permission.',
          422,
          'BOSTA_KEY_FORBIDDEN',
        );
      }
      if (kind === 'RATE_LIMITED' || kind === 'UNAVAILABLE') {
        throw new AppError('Bosta could not be reached just now. Please try again in a few minutes.', 503, 'BOSTA_UNAVAILABLE');
      }
      throw new AppError(
        'Bosta answered in a way Metrico did not expect, so the key could not be checked. Please try again, and contact support if it keeps happening.',
        502,
        'BOSTA_UNEXPECTED',
      );
    }
  }

  private async requireEnabled(storeId: string) {
    if (!(await this.flags.isEnabled(storeId, 'bosta-integration'))) {
      throw new AppError('Bosta is not enabled for this store', 404, 'NOT_ENABLED');
    }
  }

  /** Never returns the API key or the webhook secret. */
  async status(storeId: string) {
    await this.requireEnabled(storeId);
    const connection = await this.repository.find(storeId);
    if (!connection || connection.status === 'DISCONNECTED') {
      return { connected: false as const, status: connection?.status ?? ('NOT_CONNECTED' as const) };
    }
    return {
      connected: connection.status === 'ACTIVE',
      status: connection.status,
      // `VERIFIED` means Bosta accepted the key on a Read Only GET when it was connected (mocked until AHM-204).
      verification: connection.verifiedAt ? ('VERIFIED' as const) : ('UNVERIFIED' as const),
      verifiedAt: connection.verifiedAt ?? null,
      connectedAt: connection.createdAt,
      lastSyncedAt: connection.lastSyncedAt,
      // Progress of reading past shipments from Bosta; null until it has started.
      historyImport: connection.historyImport,
      webhook: connection.webhookToken ? webhookSetup(connection.webhookToken) : null,
    };
  }

  async connect(storeId: string, apiKey: string) {
    await this.requireEnabled(storeId);
    await this.validate(apiKey);
    const previous = await this.repository.find(storeId);
    const webhook = newWebhookCredentials();
    const connection = await this.repository.upsert({
      storeId,
      credentialCiphertext: encryptSecret(apiKey),
      webhookToken: webhook.token,
      webhookSecretCiphertext: webhook.secretCiphertext,
    });
    // Starts the history import, or catches up on the time away; never fails the connection.
    await this.importer.onConnected(storeId, previous?.lastSyncedAt ?? null);
    return {
      connected: true as const,
      status: connection.status,
      verification: 'VERIFIED' as const,
      webhook: webhookSetup(webhook.token, webhook.secret),
    };
  }

  async rotateWebhook(storeId: string) {
    await this.requireEnabled(storeId);
    const webhook = newWebhookCredentials();
    const rotated = await this.repository.rotateWebhook(storeId, {
      webhookToken: webhook.token,
      webhookSecretCiphertext: webhook.secretCiphertext,
    });
    if (!rotated) throw new AppError('Bosta is not connected', 409, 'NOT_CONNECTED');
    return { webhook: webhookSetup(webhook.token, webhook.secret) };
  }

  async disconnect(storeId: string) {
    // Disconnecting never needs the flag: a store must be able to leave even if the flag was switched off.
    await this.importer.onDisconnected(storeId).catch(() => undefined);
    await this.repository.disconnect(storeId);
    return { disconnected: true as const };
  }
}

export const bostaConnectionService = new BostaConnectionService();
