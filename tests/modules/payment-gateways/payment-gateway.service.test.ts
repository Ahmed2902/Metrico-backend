import { describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../../../src/modules/integrations/index.js';
import { hmacHex } from '../../../src/modules/payment-gateways/gateway.js';
import { kashierSignaturePayload } from '../../../src/modules/payment-gateways/kashier.js';
import { PaymobApiError } from '../../../src/modules/payment-gateways/paymob.client.js';
import { PaymentGatewayService } from '../../../src/modules/payment-gateways/payment-gateway.service.js';
import type { PaymentGatewayRepository } from '../../../src/modules/payment-gateways/payment-gateway.repository.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const KEY = 'kashier-payment-api-key';
const data: Record<string, unknown> = {
  amount: 250,
  currency: 'EGP',
  kashierOrderId: 'K-1',
  merchantOrderId: '1001',
  method: 'card',
  orderReference: 'R-1',
  status: 'SUCCESS',
  transactionId: 'TX-1',
  transactionResponseCode: '00',
  creationDate: '2026-12-01T10:00:00.000Z',
  signatureKeys: ['amount', 'currency', 'kashierOrderId', 'merchantOrderId', 'method', 'orderReference', 'status', 'transactionId', 'transactionResponseCode'],
};
const signature = hmacHex('sha256', KEY, kashierSignaturePayload(data)!);

function build(overrides: Partial<PaymentGatewayRepository> = {}) {
  const repository = {
    list: vi.fn().mockResolvedValue([]),
    feeCounts: vi.fn().mockResolvedValue(new Map()),
    setApiKey: vi.fn().mockResolvedValue(true),
    upsertConnection: vi.fn().mockResolvedValue({ status: 'ACTIVE' }),
    disconnect: vi.fn().mockResolvedValue(true),
    findActiveByToken: vi.fn().mockResolvedValue({ id: 'c1', storeId, provider: 'KASHIER', credentialCiphertext: encryptSecret(KEY) }),
    matchOrder: vi.fn().mockResolvedValue({ matchStatus: 'MATCHED', orderId: 'order-1' }),
    saveTransaction: vi.fn().mockResolvedValue('CREATED'),
    ...overrides,
  } as unknown as PaymentGatewayRepository;
  const service = new PaymentGatewayService(repository);
  return { service, repository };
}
const webhook = (sig = signature, token = 'tok') => ({ token, body: { event: 'pay', data }, query: {}, headers: { 'x-kashier-signature': sig } });

describe('payment gateway service', () => {
  it('checks a Paymob API key before it is saved, encrypts it and never returns it', async () => {
    const { repository } = build();
    const token = vi.fn().mockResolvedValue('t');
    const service = new PaymentGatewayService(repository, { token });
    expect(await service.setApiKey(storeId, 'PAYMOB', 'paymob-api-key')).toEqual({ provider: 'PAYMOB', apiKey: 'SAVED' });
    expect(vi.mocked(repository.setApiKey).mock.calls[0]![2]).not.toContain('paymob-api-key');
    token.mockRejectedValue(new PaymobApiError('INVALID_KEY'));
    await expect(service.setApiKey(storeId, 'PAYMOB', 'wrong-api-key')).rejects.toMatchObject({ code: 'PAYMOB_KEY_INVALID' });
    token.mockRejectedValue(new PaymobApiError('UNAVAILABLE'));
    await expect(service.setApiKey(storeId, 'PAYMOB', 'paymob-api-key')).rejects.toMatchObject({ code: 'PAYMOB_UNAVAILABLE' });
    expect(repository.setApiKey).toHaveBeenCalledTimes(1);
    expect(await service.setApiKey(storeId, 'PAYMOB', null)).toMatchObject({ apiKey: 'MISSING' });
    await expect(service.setApiKey(storeId, 'KASHIER', 'x'.repeat(10))).rejects.toMatchObject({ code: 'GATEWAY_API_KEY_NOT_NEEDED' });
  });

  it('stores a verified transaction and links it to the matched order', async () => {
    const { service, repository } = build();
    await expect(service.receive(webhook())).resolves.toEqual({ accepted: true, outcome: 'CREATED', matchStatus: 'MATCHED' });
    expect(repository.matchOrder).toHaveBeenCalledWith(storeId, '1001');
    expect(vi.mocked(repository.saveTransaction).mock.calls[0]![1]).toMatchObject({ providerTransactionId: 'TX-1', status: 'PAID', fee: null });
  });

  it('keeps an unmatched transaction as Unmatched instead of guessing an order', async () => {
    const { service } = build({ matchOrder: vi.fn().mockResolvedValue({ matchStatus: 'UNMATCHED', orderId: null }) } as never);
    await expect(service.receive(webhook())).resolves.toMatchObject({ matchStatus: 'UNMATCHED' });
  });

  it('stores nothing for a bad signature and answers 401', async () => {
    const { service, repository } = build();
    await expect(service.receive(webhook('0'.repeat(64)))).rejects.toMatchObject({ statusCode: 401 });
    expect(repository.saveTransaction).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown or disconnected token', async () => {
    const { service } = build({ findActiveByToken: vi.fn().mockResolvedValue(null) } as never);
    await expect(service.receive(webhook())).rejects.toMatchObject({ statusCode: 404 });
  });

  it('is open to every store and never returns the secret', async () => {
    const on = build();
    const connected = await on.service.connect(storeId, 'KASHIER', 'a-long-secret');
    expect(JSON.stringify(connected)).not.toContain('a-long-secret');
    expect(vi.mocked(on.repository.upsertConnection).mock.calls[0]![0].credentialCiphertext).not.toContain('a-long-secret');
    const status = await on.service.status(storeId);
    expect(status.gateways.map((g) => g.status)).toEqual(['NOT_CONNECTED', 'NOT_CONNECTED']);
  });
});
