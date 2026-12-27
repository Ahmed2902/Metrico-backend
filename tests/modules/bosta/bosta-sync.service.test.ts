import { describe, expect, it, vi } from 'vitest';

import { encryptSecret } from '../../../src/modules/integrations/index.js';
import { BostaApiError } from '../../../src/modules/bosta/bosta.client.js';
import { BostaSyncService } from '../../../src/modules/bosta/sync/bosta-sync.service.js';

const connection = { id: 'c1', storeId: 's1', credentialCiphertext: encryptSecret('KEY-12345678') };
const shipment = { id: 'sh1', providerShipmentId: 'abc', rawType: 'SEND', rawState: '24', status: 'IN_TRANSIT' };

function setup(delivery: () => Promise<unknown>, shipments = [shipment]) {
  const repository = {
    findActiveConnection: vi.fn(async () => connection),
    listActiveConnections: vi.fn(async () => [connection]),
    listOpenShipments: vi.fn(async () => shipments),
    listWithoutFinalFee: vi.fn(async () => []),
    fillCurrency: vi.fn(async () => undefined),
    markChecked: vi.fn(async () => undefined),
    markReauthRequired: vi.fn(async () => undefined),
    recordRun: vi.fn(async () => undefined),
  };
  const applier = { applyUpdate: vi.fn(async () => ({ shipmentId: 'sh1', status: 'DELIVERED' })) };
  const client = { getDelivery: vi.fn(delivery) };
  return { repository, applier, client, service: new BostaSyncService(repository as never, applier as never, client as never) };
}

describe('BostaSyncService', () => {
  it('applies a changed state as a POLL event using the stored credential', async () => {
    const { service, applier, client } = setup(async () => ({ state: 45, type: 'SEND', updatedAt: new Date('2026-12-01T10:00:00Z') }));
    expect(await service.syncStore('s1')).toMatchObject({ checked: 1, updated: 1 });
    const auth = client.getDelivery.mock.calls[0]![0] as { headers(): Record<string, string> };
    expect(auth.headers()).toEqual({ Authorization: 'KEY-12345678' });
    expect(applier.applyUpdate).toHaveBeenCalledWith(expect.objectContaining({
      source: 'POLL', rawState: '45', status: 'DELIVERED', kind: 'FORWARD', occurredAt: new Date('2026-12-01T10:00:00Z'),
      evidence: expect.objectContaining({ occurredAtSource: 'bosta' }),
    }));
  });

  it('labels the time as observed when Bosta gives none', async () => {
    const { service, applier } = setup(async () => ({ state: 45, type: 'SEND' }));
    await service.syncStore('s1');
    expect(applier.applyUpdate).toHaveBeenCalledWith(expect.objectContaining({ evidence: expect.objectContaining({ occurredAtSource: 'observed' }) }));
  });

  it('writes no history when nothing changed or the state is unreadable', async () => {
    const same = setup(async () => ({ state: 24, type: 'SEND' }));
    expect(await same.service.syncStore('s1')).toMatchObject({ unchanged: 1, updated: 0 });
    const unreadable = setup(async () => ({}));
    expect(await unreadable.service.syncStore('s1')).toMatchObject({ unchanged: 1, updated: 0 });
    expect(same.applier.applyUpdate).not.toHaveBeenCalled();
    expect(unreadable.applier.applyUpdate).not.toHaveBeenCalled();
  });

  it('keeps the current status when the type cannot be read', async () => {
    const { service, applier } = setup(async () => ({ state: 45 }), [{ ...shipment, rawType: null as never }]);
    await service.syncStore('s1');
    expect(applier.applyUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: null }));
  });

  it('marks the connection as needing a new key when Bosta rejects it, and stops', async () => {
    const { service, repository, client } = setup(async () => { throw new BostaApiError('INVALID_KEY', 401); }, [shipment, { ...shipment, id: 'sh2' }]);
    expect(await service.syncStore('s1')).toMatchObject({ stopped: 'REAUTH' });
    expect(repository.markReauthRequired).toHaveBeenCalledWith('c1');
    expect(client.getDelivery).toHaveBeenCalledTimes(1);
  });

  it('pauses on rate limit without marking the key bad', async () => {
    const { service, repository } = setup(async () => { throw new BostaApiError('RATE_LIMITED', 429); });
    expect(await service.syncStore('s1')).toMatchObject({ stopped: 'RATE_LIMITED' });
    expect(repository.markReauthRequired).not.toHaveBeenCalled();
  });

  it('one shipment Bosta cannot return does not block the rest', async () => {
    let n = 0;
    const { service, applier } = setup(async () => { if (n++ === 0) throw new BostaApiError('NOT_FOUND', 404); return { state: 45, type: 'SEND' }; }, [shipment, { ...shipment, id: 'sh2', providerShipmentId: 'def' }]);
    expect(await service.syncStore('s1')).toMatchObject({ failed: 1, updated: 1 });
    expect(applier.applyUpdate).toHaveBeenCalledTimes(1);
  });

  it('refuses when Bosta is not connected', async () => {
    const { service, repository } = setup(async () => ({}));
    repository.findActiveConnection.mockResolvedValueOnce(null as never);
    await expect(service.syncStore('s1')).rejects.toMatchObject({ statusCode: 409 });
  });
});
