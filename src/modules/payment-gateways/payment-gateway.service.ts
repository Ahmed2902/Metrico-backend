import { randomBytes } from 'node:crypto';

import { paymentGatewayWebhookUrl } from '../../config/public-urls.js';
import { AppError } from '../../errors/app-error.js';
import { featureFlagService } from '../feature-flags/index.js';
import { decryptSecret, encryptSecret } from '../integrations/index.js';
import { kashier } from './kashier.js';
import { GATEWAY_PROVIDERS, type GatewayProvider, type PaymentGatewayProvider } from './gateway.js';
import { paymentGatewayRepository, type PaymentGatewayRepository } from './payment-gateway.repository.js';
import { paymob } from './paymob.js';

const PROVIDERS: Record<GatewayProvider, PaymentGatewayProvider> = { PAYMOB: paymob, KASHIER: kashier };

export const GATEWAY_SECRET_LABEL: Record<GatewayProvider, string> = {
  PAYMOB: 'HMAC secret (Paymob dashboard, Settings)',
  KASHIER: 'Payment API Key (Kashier dashboard, Integrations)',
};

export function isGatewayProvider(value: string): value is GatewayProvider {
  return (GATEWAY_PROVIDERS as readonly string[]).includes(value);
}

const newToken = () => randomBytes(24).toString('base64url');

type Flags = Pick<typeof featureFlagService, 'isEnabled'>;

export class PaymentGatewayService {
  constructor(
    private readonly repository: PaymentGatewayRepository = paymentGatewayRepository,
    private readonly flags: Flags = featureFlagService,
  ) {}

  private async requireEnabled(storeId: string) {
    if (!(await this.flags.isEnabled(storeId, 'payment-gateways'))) {
      throw new AppError('Payment gateways are not enabled for this store', 404, 'NOT_ENABLED');
    }
  }

  /** Never returns a secret. Lists each provider so the page can show "Not connected" instead of hiding it. */
  async status(storeId: string) {
    await this.requireEnabled(storeId);
    const rows = await this.repository.list(storeId);
    return {
      gateways: GATEWAY_PROVIDERS.map((provider) => {
        const row = rows.find((r) => r.provider === provider);
        return {
          provider,
          secretLabel: GATEWAY_SECRET_LABEL[provider],
          status: row?.status ?? 'NOT_CONNECTED',
          connectedAt: row?.createdAt ?? null,
        };
      }),
      verification: { state: 'UNVERIFIED' as const, label: 'Built from documentation, not tested against a live account' },
    };
  }

  async connect(storeId: string, provider: GatewayProvider, secret: string) {
    await this.requireEnabled(storeId);
    const token = newToken();
    const row = await this.repository.upsertConnection({
      storeId,
      provider,
      credentialCiphertext: encryptSecret(secret),
      webhookToken: token,
    });
    // The URL is shown now because it holds the token; the secret is never shown again.
    return { provider, status: row.status, webhookUrl: paymentGatewayWebhookUrl(token) };
  }

  async disconnect(storeId: string, provider: GatewayProvider) {
    const changed = await this.repository.disconnect(storeId, provider, newToken());
    return { provider, status: changed ? ('DISCONNECTED' as const) : ('NOT_CONNECTED' as const) };
  }

  /**
   * Public webhook. The signature is verified with the merchant's saved secret before anything is parsed or
   * stored. A transaction is saved even when no order matches it, as Unmatched, so nothing is dropped.
   */
  async receive(input: { token: string; body: unknown; query: Record<string, unknown>; headers: Record<string, string | string[] | undefined> }) {
    const connection = await this.repository.findActiveByToken(input.token);
    if (!connection || !connection.credentialCiphertext) {
      throw new AppError('Webhook not found', 404, 'WEBHOOK_NOT_FOUND');
    }
    const result = PROVIDERS[connection.provider].verifyWebhook({
      body: input.body,
      query: input.query,
      headers: input.headers,
      secret: decryptSecret(connection.credentialCiphertext),
    });
    if (!result.ok) {
      if (result.reason === 'BAD_SIGNATURE') throw new AppError('Invalid webhook signature', 401, 'WEBHOOK_UNAUTHORIZED');
      throw new AppError('Invalid webhook body', 400, 'WEBHOOK_INVALID');
    }
    const match = await this.repository.matchOrder(connection.storeId, result.transaction.merchantOrderRef);
    const outcome = await this.repository.saveTransaction(connection, result.transaction, match);
    return { accepted: true as const, outcome, matchStatus: match.matchStatus };
  }
}

export const paymentGatewayService = new PaymentGatewayService();
