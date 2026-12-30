import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

const DAY_MS = 86_400_000;
const round = (value: number) => Math.round(value * 100) / 100;

/** The company card payments go through in the demo: Paymob where there is a courier, Kashier where there is none. */
export const demoCardGateway = (scenario: 'courier' | 'no-courier') => (scenario === 'courier' ? ({ provider: 'PAYMOB', key: 'paymob', name: 'Paymob' } as const) : ({ provider: 'KASHIER', key: 'kashier', name: 'Kashier' } as const));

/**
 * What the payment company says about each card payment (docs/PAYMENT_GATEWAYS.md). With a courier every fee has its VAT; without one some
 * payments have a fee without a word about VAT, and two have no fee at all. The payout comes three days after the payment.
 */
export async function seedDemoGateways(client: PrismaClient, input: { storeId: string; scenario: 'courier' | 'no-courier'; currencyCode: string; averagePrice: number; now: Date; id: (key: string) => string; orders: readonly Prisma.OrderCreateManyInput[]; gateways: readonly Prisma.OrderPaymentGatewayCreateManyInput[] }) {
  const { storeId, now, id } = input;
  const { provider, key } = demoCardGateway(input.scenario);
  const connectionId = id('gateway-connection');
  // Connected two days before the first order, because it has the payments of all of them.
  const firstOrder = Math.min(now.getTime(), ...input.orders.map((o) => new Date(o.processedAt ?? o.shopifyCreatedAt).getTime()));
  await client.paymentGatewayConnection.create({ data: { id: connectionId, storeId, provider, status: 'ACTIVE', credentialCiphertext: 'demo', webhookToken: `demo-${connectionId}`, apiKeyCiphertext: provider === 'PAYMOB' ? 'demo' : null, createdAt: new Date(firstOrder - 2 * DAY_MS) } });
  const orders = new Map(input.orders.map((o) => [o.id, o]));
  const paid = input.gateways.filter((g) => g.gatewayKey === key);
  const rows = paid.map((g, index): Prisma.PaymentGatewayTransactionCreateManyInput => {
    const order = orders.get(g.orderId)!;
    const occurredAt = new Date(order.processedAt ?? order.shopifyCreatedAt);
    const amount = Number(g.amount);
    const net = round(amount * 0.0275 + input.averagePrice * 0.003);
    const saysVat = provider === 'PAYMOB' || index % 9 !== 0;
    const vat = saysVat ? round(net * 0.14) : null;
    const fee = round(net + (vat ?? 0));
    const known = provider === 'PAYMOB' || index >= 2;
    const settledAt = new Date(occurredAt.getTime() + 3 * DAY_MS);
    return {
      id: id(`gateway-payment:${g.orderId}`), storeId, connectionId, provider, providerTransactionId: `demo-${index + 1}`, merchantOrderRef: order.name ?? null, status: 'PAID', kind: 'TRANSACTION',
      amount, currencyCode: input.currencyCode, occurredAt, matchStatus: 'MATCHED', orderId: g.orderId,
      feeAmount: known ? fee : null, feeVatAmount: known ? vat : null, settledAmount: known ? round(amount - fee) : null,
      settledAt: known && settledAt <= now ? settledAt : null, feeCheckedAt: provider === 'PAYMOB' ? now : null,
    };
  });
  for (let i = 0; i < rows.length; i += 1000) await client.paymentGatewayTransaction.createMany({ data: rows.slice(i, i + 1000) });
}
