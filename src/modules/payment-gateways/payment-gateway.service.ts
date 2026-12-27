import { randomBytes } from 'node:crypto';

import { paymentGatewayWebhookUrl } from '../../config/public-urls.js';
import { AppError } from '../../errors/app-error.js';
import { decryptSecret, encryptSecret } from '../integrations/index.js';
import { kashier } from './kashier.js';
import { GATEWAY_PROVIDERS, type GatewayProvider, type PaymentGatewayProvider } from './gateway.js';
import { paymentGatewayRepository, type PaymentGatewayRepository } from './payment-gateway.repository.js';
import { paymob } from './paymob.js';
import { PaymobApiError, paymobClient, type PaymobClient } from './paymob.client.js';

const PROVIDERS: Record<GatewayProvider, PaymentGatewayProvider> = { PAYMOB: paymob, KASHIER: kashier };

export const GATEWAY_SECRET_LABEL: Record<GatewayProvider, string> = {
  PAYMOB: 'HMAC secret (Paymob dashboard, Settings)',
  KASHIER: 'Payment API Key (Kashier dashboard, Integrations)',
};

export function isGatewayProvider(value: string): value is GatewayProvider {
  return (GATEWAY_PROVIDERS as readonly string[]).includes(value);
}

const newToken = () => randomBytes(24).toString('base64url');

export class PaymentGatewayService {
  constructor(
    private readonly repository: PaymentGatewayRepository = paymentGatewayRepository,
    private readonly paymobApi: Pick<PaymobClient, 'token'> = paymobClient,
  ) {}

  /** Never returns a secret. Lists each provider so the page can show "Not connected" instead of hiding it. */
  async status(storeId: string) {
    const [rows, counts] = await Promise.all([this.repository.list(storeId), this.repository.feeCounts(storeId)]);
    return {
      gateways: GATEWAY_PROVIDERS.map((provider) => {
        const row = rows.find((r) => r.provider === provider);
        return {
          provider,
          secretLabel: GATEWAY_SECRET_LABEL[provider],
          status: row?.status ?? 'NOT_CONNECTED',
          connectedAt: row?.createdAt ?? null,
          fees: {
            // Kashier sends its fees with each payment. Paymob's are read with an API key.
            apiKey: provider !== 'PAYMOB' ? ('NOT_NEEDED' as const) : !row?.apiKeyCiphertext ? ('MISSING' as const) : row.apiKeyRejectedAt ? ('REJECTED' as const) : ('SAVED' as const),
            ...(counts.get(provider) ?? { payments: 0, withFee: 0, withVat: 0, paidOut: 0 }),
          },
        };
      }),
      verification: { state: 'UNVERIFIED' as const, label: 'Built from documentation, not tested against a live account' },
    };
  }

  async connect(storeId: string, provider: GatewayProvider, secret: string) {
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

  /** Paymob's API key, checked with Paymob before it is saved. Null takes it out. Never returned, never logged. */
  async setApiKey(storeId: string, provider: GatewayProvider, apiKey: string | null) {
    if (provider !== 'PAYMOB') throw new AppError('This gateway needs no API key', 400, 'GATEWAY_API_KEY_NOT_NEEDED');
    if (apiKey !== null) {
      try {
        await this.paymobApi.token(apiKey);
      } catch (error) {
        const kind = error instanceof PaymobApiError ? error.kind : 'UNEXPECTED';
        if (kind === 'INVALID_KEY') throw new AppError('Paymob did not accept this API key. Copy it again from the Paymob dashboard, under Settings, Account info.', 422, 'PAYMOB_KEY_INVALID');
        if (kind === 'RATE_LIMITED' || kind === 'UNAVAILABLE') throw new AppError('Paymob could not be reached just now. Please try again in a few minutes.', 503, 'PAYMOB_UNAVAILABLE');
        throw new AppError('Paymob answered in a way Metrico did not expect, so the key could not be checked.', 502, 'PAYMOB_UNEXPECTED');
      }
    }
    if (!(await this.repository.setApiKey(storeId, provider, apiKey === null ? null : encryptSecret(apiKey)))) throw new AppError('Connect Paymob first', 409, 'NOT_CONNECTED');
    return { provider, apiKey: apiKey === null ? ('MISSING' as const) : ('SAVED' as const) };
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
