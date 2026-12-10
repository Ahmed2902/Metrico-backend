import { prisma } from '../../lib/prisma.js';
import type { ParsedGatewayTransaction, GatewayProvider } from './gateway.js';

const connectionSelect = { id: true, storeId: true, provider: true, status: true, createdAt: true, updatedAt: true } as const;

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
      data: { status: 'DISCONNECTED', credentialCiphertext: '', webhookToken: replacementToken },
    });
    return result.count > 0;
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
      feeAmount: tx.feeAmount,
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
