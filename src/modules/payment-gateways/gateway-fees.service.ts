import { logger } from '../../lib/logger.js';
import { decryptSecret } from '../integrations/index.js';
import { paymentGatewayRepository, type PaymentGatewayRepository } from './payment-gateway.repository.js';
import { PaymobApiError, paymobClient, type PaymobClient } from './paymob.client.js';

const PER_RUN = 200;
/** No further store is started after this, so one run never reaches into the next. */
const RUN_MS = 30 * 60_000;

/**
 * Reads the fee, the VAT and the payout of card payments from Paymob, with the API key the merchant gave (docs/PAYMENT_GATEWAYS.md).
 * Kashier sends them in its webhook. A read never happens while someone looks at a page.
 */
export class GatewayFeesService {
  constructor(
    private readonly repository: Pick<PaymentGatewayRepository, 'connectionsWithApiKey' | 'withoutFee' | 'saveFee' | 'markFeeChecked' | 'markApiKeyRejected'> = paymentGatewayRepository,
    private readonly client: Pick<PaymobClient, 'token' | 'transactionFee'> = paymobClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The scheduled run. One store failing never stops the others. */
  async readAll() {
    const started = Date.now();
    let read = 0;
    for (const connection of await this.repository.connectionsWithApiKey()) {
      if (Date.now() - started > RUN_MS) break;
      try {
        read += await this.readConnection(connection);
      } catch (error) {
        logger.warn({ connectionId: connection.id, message: error instanceof PaymobApiError ? error.message : 'read failed' }, 'Paymob fees could not be read');
      }
    }
    return { read };
  }

  private async readConnection(connection: { id: string; apiKeyCiphertext: string }): Promise<number> {
    const rows = await this.repository.withoutFee(connection.id, this.now(), PER_RUN);
    if (rows.length === 0) return 0;
    let token: string;
    try {
      token = await this.client.token(decryptSecret(connection.apiKeyCiphertext));
    } catch (error) {
      if (error instanceof PaymobApiError && error.kind === 'INVALID_KEY') await this.repository.markApiKeyRejected(connection.id, connection.apiKeyCiphertext, this.now());
      throw error;
    }
    let read = 0;
    for (const row of rows) {
      try {
        const answer = await this.client.transactionFee(token, row.providerTransactionId);
        // Figures about another amount or currency are not about the payment Metrico has.
        const same = row.amount !== null && answer.amount !== null && Math.round(answer.amount * 100) === Math.round(row.amount * 100) && (answer.currencyCode === null || answer.currencyCode === row.currencyCode);
        if (same) await this.repository.saveFee(row.id, answer, this.now());
        else await this.repository.markFeeChecked(row.id, this.now());
        read += 1;
      } catch (error) {
        if (error instanceof PaymobApiError && (error.kind === 'NOT_FOUND' || error.kind === 'UNEXPECTED')) {
          // One payment Paymob cannot return must not block the rest.
          await this.repository.markFeeChecked(row.id, this.now());
          continue;
        }
        // The token was just made with a key Paymob accepts, so a refusal here is not a bad key.
        throw error;
      }
    }
    return read;
  }
}

export const gatewayFeesService = new GatewayFeesService();
