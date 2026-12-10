import { describe, expect, it, vi } from 'vitest';

import { encryptSecret, registerShipmentObserver } from '../../../src/modules/integrations/index.js';
import { BostaWebhookService } from '../../../src/modules/bosta/webhook/bosta-webhook.service.js';

const SECRET = 'webhook-secret-value';
const connection = { id: 'conn-1', storeId: 'store-1', webhookSecretCiphertext: encryptSecret(SECRET) };
const body = {
  _id: 'abc123',
  trackingNumber: 48089608,
  state: 45,
  type: 'SEND',
  timeStamp: 1689252908261,
  cod: 450,
  businessReference: '#1042',
};

function setup(overrides: Record<string, unknown> = {}) {
  const repository = {
    findActiveConnectionByToken: vi.fn(async (token: string) => (token === 'tok' ? connection : null)),
    createDelivery: vi.fn(async () => ({ delivery: { id: 'd1' }, duplicate: false })),
    listDueDeliveryIds: vi.fn(async () => ['d1']),
    tryClaim: vi.fn(async () => true),
    getDelivery: vi.fn(async () => ({
      id: 'd1',
      attempts: 1,
      payload: body,
      courierConnection: { id: 'conn-1', storeId: 'store-1', status: 'ACTIVE' },
    })),
    applyUpdate: vi.fn(async () => ({ shipmentId: 's1', status: 'DELIVERED' })),
    markProcessed: vi.fn(async () => undefined),
    markIgnored: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
    ...overrides,
  };
  return { repository, service: new BostaWebhookService(repository as never) };
}

describe('BostaWebhookService.receive', () => {
  it('rejects an unknown token, a missing secret and a wrong secret before storing anything', async () => {
    const { service, repository } = setup();
    await expect(service.receive({ token: 'nope', secret: SECRET, body })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.receive({ token: 'tok', secret: undefined, body })).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.receive({ token: 'tok', secret: `${SECRET}x`, body })).rejects.toMatchObject({ statusCode: 401 });
    expect(repository.createDelivery).not.toHaveBeenCalled();
  });

  it('rejects a body that is not a status change', async () => {
    const { service, repository } = setup();
    await expect(service.receive({ token: 'tok', secret: SECRET, body: { hello: 'world' } })).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(repository.createDelivery).not.toHaveBeenCalled();
  });

  it('stores only the documented fields, never receiver details', async () => {
    const { service, repository } = setup();
    await service.receive({
      token: 'tok',
      secret: SECRET,
      body: { ...body, receiver: { fullName: 'Jane', phone: '+20100000000' }, dropOffAddress: { street: 'x' } },
    });
    const stored = JSON.stringify(repository.createDelivery.mock.calls[0]![0]);
    expect(stored).not.toContain('Jane');
    expect(stored).not.toContain('+2010');
    expect(stored).not.toContain('dropOffAddress');
    expect(stored).toContain('abc123');
  });

  it('derives the same delivery id for a replay and does not process a duplicate again', async () => {
    const { service, repository } = setup({
      createDelivery: vi.fn(async () => ({ delivery: { id: 'd1' }, duplicate: true })),
    });
    const result = await service.receive({ token: 'tok', secret: SECRET, body });
    expect(result).toMatchObject({ accepted: true, duplicate: true });
    expect(repository.applyUpdate).not.toHaveBeenCalled();
  });

  it('applies the state change with the documented mapping and millisecond time', async () => {
    const { service, repository } = setup();
    await service.receive({ token: 'tok', secret: SECRET, body });
    expect(repository.applyUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        storeId: 'store-1',
        connectionId: 'conn-1',
        providerShipmentId: 'abc123',
        trackingNumber: '48089608',
        merchantReference: '#1042',
        kind: 'FORWARD',
        status: 'DELIVERED',
        rawState: '45',
        codAmount: 450,
        occurredAt: new Date(1689252908261),
      }),
    );
    expect(repository.markProcessed).toHaveBeenCalledWith('d1');
  });

  it('keeps the stored delivery for retry when applying fails, and still answers Bosta', async () => {
    const { service, repository } = setup({
      applyUpdate: vi.fn(async () => {
        throw new Error('database unavailable');
      }),
    });
    const result = await service.receive({ token: 'tok', secret: SECRET, body });
    expect(result.accepted).toBe(true);
    expect(repository.markFailed).toHaveBeenCalledWith('d1', 1, 'database unavailable');
    expect(repository.markProcessed).not.toHaveBeenCalled();
  });

  it('keeps the current status when the body carries no type (the code is ambiguous without it)', async () => {
    const { type: _type, ...untyped } = body;
    const { service, repository } = setup({
      getDelivery: vi.fn(async () => ({
        id: 'd1',
        attempts: 1,
        payload: untyped,
        courierConnection: { id: 'conn-1', storeId: 'store-1', status: 'ACTIVE' },
      })),
    });
    await service.receive({ token: 'tok', secret: SECRET, body: untyped });
    expect(repository.applyUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: null, kind: 'UNKNOWN' }));
  });
});

describe('shipment observers', () => {
  it('tells observers which shipment changed, and an observer that throws does not fail the webhook', async () => {
    const seen: string[] = [];
    registerShipmentObserver(async (storeId, shipmentId) => {
      seen.push(`${storeId}:${shipmentId}`);
      throw new Error('observer broke');
    });
    const { service, repository } = setup();
    const result = await service.receive({ token: 'tok', secret: SECRET, body });
    expect(result.accepted).toBe(true);
    expect(seen).toContain('store-1:s1');
    expect(repository.markProcessed).toHaveBeenCalledWith('d1');
  });
});

describe('BostaWebhookService.processDue', () => {
  it('ignores a delivery whose connection was disconnected', async () => {
    const { service, repository } = setup({
      getDelivery: vi.fn(async () => ({
        id: 'd1',
        attempts: 1,
        payload: body,
        courierConnection: { id: 'conn-1', storeId: 'store-1', status: 'DISCONNECTED' },
      })),
    });
    expect(await service.processDue()).toMatchObject({ claimed: 1, ignored: 1, processed: 0 });
    expect(repository.applyUpdate).not.toHaveBeenCalled();
  });

  it('skips a delivery another worker already claimed', async () => {
    const { service, repository } = setup({ tryClaim: vi.fn(async () => false) });
    expect(await service.processDue()).toMatchObject({ claimed: 0 });
    expect(repository.applyUpdate).not.toHaveBeenCalled();
  });
});
