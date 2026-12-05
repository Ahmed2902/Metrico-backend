import { randomBytes } from 'node:crypto';

import { bostaWebhookUrl } from '../../../config/public-urls.js';
import { AppError } from '../../../errors/app-error.js';
import { featureFlagService } from '../../feature-flags/index.js';
import { encryptSecret } from '../../integrations/index.js';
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
  ) {}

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
      // Docs-only until a real account confirms it (AHM-204): Metrico has not called Bosta with this key.
      verification: 'UNVERIFIED' as const,
      connectedAt: connection.createdAt,
      lastSyncedAt: connection.lastSyncedAt,
      webhook: connection.webhookToken ? webhookSetup(connection.webhookToken) : null,
    };
  }

  async connect(storeId: string, apiKey: string) {
    await this.requireEnabled(storeId);
    const webhook = newWebhookCredentials();
    const connection = await this.repository.upsert({
      storeId,
      credentialCiphertext: encryptSecret(apiKey),
      webhookToken: webhook.token,
      webhookSecretCiphertext: webhook.secretCiphertext,
    });
    return {
      connected: true as const,
      status: connection.status,
      verification: 'UNVERIFIED' as const,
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
    await this.repository.disconnect(storeId);
    return { disconnected: true as const };
  }
}

export const bostaConnectionService = new BostaConnectionService();
