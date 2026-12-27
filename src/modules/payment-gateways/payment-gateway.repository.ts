import { prisma } from '../../lib/prisma.js';
import type { PaymobTransactionFee } from './paymob.client.js';
import type { ParsedGatewayTransaction, GatewayProvider } from './gateway.js';

const connectionSelect = { id: true, storeId: true, provider: true, status: true, createdAt: true, updatedAt: true, apiKeyCiphertext: true, apiKeyRejectedAt: true } as const;
const DAY_MS = 86_400_000;
/** How long a payment without a fee, or without a payout, is asked for again, once a day. */
const FEE_RETRY_DAYS = 45;

export type OrderMatch =
  | { matchStatus: 'MATCHED'; orderId: string }
  | { matchStatus: 'UNMATCHED' | 'AMBIGUOUS'; orderId: null };

export class PaymentGatewayRepository {
  list(storeId: string) {
    return prisma.paymentGatewayConnection.findMany({
      where: { storeId },
      select: connectionSelect,
      orderBy: { provider: 'asc' },
    });
  }

  upsertConnection(input: { storeId: string; provider: GatewayProvider; credentialCiphertext: string; webhookToken: string }) {
    const data = { status: 'ACTIVE' as const, credentialCiphertext: input.credentialCiphertext, webhookToken: input.webhookToken };
    return prisma.paymentGatewayConnection.upsert({
      where: { storeId_provider: { storeId: input.storeId, provider: input.provider } },
      create: { storeId: input.storeId, provider: input.provider, ...data },
      update: data,
      select: connectionSelect,
    });
  }

  /** Disconnecting also drops the credential and replaces the token, so the old URL stops resolving at once. */
  async disconnect(storeId: string, provider: GatewayProvider, replacementToken: string) {
    const result = await prisma.paymentGatewayConnection.updateMany({
      where: { storeId, provider, status: { not: 'DISCONNECTED' } },
      data: { status: 'DISCONNECTED', credentialCiphertext: '', apiKeyCiphertext: null, apiKeyRejectedAt: null, webhookToken: replacementToken },
    });
    return result.count > 0;
  }

  /** Null takes the key out. False: this gateway is not connected. */
  async setApiKey(storeId: string, provider: GatewayProvider, apiKeyCiphertext: string | null) {
    const result = await prisma.paymentGatewayConnection.updateMany({ where: { storeId, provider, status: 'ACTIVE' }, data: { apiKeyCiphertext, apiKeyRejectedAt: null } });
    return result.count > 0;
  }

  async markApiKeyRejected(connectionId: string, apiKeyCiphertext: string, now: Date) {
    // A key replaced in the meantime is not the one that was refused.
    await prisma.paymentGatewayConnection.updateMany({ where: { id: connectionId, apiKeyCiphertext }, data: { apiKeyRejectedAt: now } });
  }

  async connectionsWithApiKey(): Promise<Array<{ id: string; apiKeyCiphertext: string }>> {
    const rows = await prisma.paymentGatewayConnection.findMany({ where: { provider: 'PAYMOB', status: 'ACTIVE', apiKeyCiphertext: { not: null }, apiKeyRejectedAt: null }, select: { id: true, apiKeyCiphertext: true }, orderBy: { id: 'asc' } });
    return rows.map((row) => ({ id: row.id, apiKeyCiphertext: row.apiKeyCiphertext! }));
  }

  /** Paid payments without a fee or a payout, never asked for first, then newest. An old one is asked for once. */
  async withoutFee(connectionId: string, now: Date, limit: number) {
    const rows = await prisma.paymentGatewayTransaction.findMany({
      where: {
        connectionId,
        status: 'PAID',
        AND: [
          { OR: [{ feeAmount: null }, { settledAt: null }] },
          { OR: [{ feeCheckedAt: null }, { feeCheckedAt: { lt: new Date(now.getTime() - DAY_MS) }, occurredAt: { gte: new Date(now.getTime() - FEE_RETRY_DAYS * DAY_MS) } }] },
        ],
      },
      orderBy: [{ feeCheckedAt: { sort: 'asc', nulls: 'first' } }, { occurredAt: 'desc' }],
      select: { id: true, providerTransactionId: true, amount: true, currencyCode: true },
      take: limit,
    });
    return rows.map((row) => ({ ...row, amount: row.amount === null ? null : Number(row.amount) }));
  }

  async saveFee(id: string, { fee, settledAt }: Pick<PaymobTransactionFee, 'fee' | 'settledAt'>, now: Date) {
    await prisma.paymentGatewayTransaction.update({ where: { id }, data: { feeCheckedAt: now, ...(fee ?? {}), ...(settledAt ? { settledAt } : {}) } });
  }

  async markFeeChecked(id: string, now: Date) {
    await prisma.paymentGatewayTransaction.update({ where: { id }, data: { feeCheckedAt: now } });
  }

  /** Paid payments per gateway, how many have a fee, and how many say its VAT. */
  async feeCounts(storeId: string) {
    const rows = await prisma.paymentGatewayTransaction.groupBy({ by: ['provider'], where: { storeId, status: 'PAID' }, _count: { _all: true, feeAmount: true, feeVatAmount: true, settledAt: true } });
    return new Map(rows.map((r) => [r.provider, { payments: r._count._all, withFee: r._count.feeAmount, withVat: r._count.feeVatAmount, paidOut: r._count.settledAt }]));
  }

  findActiveByToken(token: string) {
    return prisma.paymentGatewayConnection.findFirst({
      where: { webhookToken: token, status: 'ACTIVE' },
      select: { id: true, storeId: true, provider: true, credentialCiphertext: true },
    });
  }

  /**
   * Exact match only. The merchant's order reference must equal the Shopify order name (with or without the
   * leading #) or the Shopify order id. Anything else is Unmatched, never guessed.
   */
  async matchOrder(storeId: string, ref: string | null): Promise<OrderMatch> {
    const value = ref?.trim();
    if (!value) return { matchStatus: 'UNMATCHED', orderId: null };
    const bare = value.replace(/^#/, '');
    const rows = await prisma.order.findMany({
      where: {
        storeId,
        OR: [
          { name: { in: [bare, `#${bare}`] } },
          { shopifyOrderId: { in: [value, `gid://shopify/Order/${bare}`] } },
        ],
      },
      select: { id: true },
      take: 2,
    });
    if (rows.length === 1) return { matchStatus: 'MATCHED', orderId: rows[0]!.id };
    return { matchStatus: rows.length === 0 ? 'UNMATCHED' : 'AMBIGUOUS', orderId: null };
  }

  /** Idempotent on the gateway's transaction id. An older event never overwrites a newer one. */
  async saveTransaction(
    connection: { id: string; storeId: string; provider: GatewayProvider },
    tx: ParsedGatewayTransaction,
    match: OrderMatch,
  ) {
    const data = {
      merchantOrderRef: tx.merchantOrderRef,
      status: tx.status,
      kind: tx.kind.slice(0, 32),
      amount: tx.amount,
      currencyCode: tx.currencyCode,
      // A later event without the fee does not take away one already known.
      ...(tx.fee ?? {}),
      occurredAt: tx.occurredAt,
      matchStatus: match.matchStatus,
      orderId: match.orderId,
    };
    const key = { storeId: connection.storeId, provider: connection.provider, providerTransactionId: tx.providerTransactionId };
    const existing = await prisma.paymentGatewayTransaction.findUnique({
      where: { storeId_provider_providerTransactionId: key },
      select: { id: true, occurredAt: true },
    });
    if (!existing) {
      await prisma.paymentGatewayTransaction.create({ data: { ...key, connectionId: connection.id, ...data } });
      return 'CREATED' as const;
    }
    if (tx.occurredAt < existing.occurredAt) return 'STALE' as const;
    await prisma.paymentGatewayTransaction.update({ where: { id: existing.id }, data });
    return 'UPDATED' as const;
  }
}

export const paymentGatewayRepository = new PaymentGatewayRepository();
