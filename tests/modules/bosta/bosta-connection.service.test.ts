import { describe, expect, it, vi } from 'vitest';

import type { AppError } from '../../../src/errors/app-error.js';
import { BostaApiError } from '../../../src/modules/bosta/bosta.client.js';
import { decryptSecret } from '../../../src/modules/integrations/index.js';
import { BostaConnectionService } from '../../../src/modules/bosta/connection/bosta-connection.service.js';

function setup(validateKey: () => Promise<void> = async () => undefined) {
  const rows: Record<string, unknown>[] = [];
  const repository = {
    find: vi.fn(async () => rows[0] ?? null),
    upsert: vi.fn(async (input: Record<string, string>) => {
      rows[0] = { ...input, status: 'ACTIVE', createdAt: new Date(), lastSyncedAt: null };
      return rows[0];
    }),
    rotateWebhook: vi.fn(async () => rows.length === 1),
    disconnect: vi.fn(async () => true),
    feeCounts: vi.fn(async () => ({ finishedParcels: 0, withFee: 0, withoutFee: 0 })),
    saveFees: vi.fn(async () => rows.length === 1),
  };
  const client = { validateKey: vi.fn(validateKey) };
  const importer = { onConnected: vi.fn(async () => undefined), onDisconnected: vi.fn(async () => undefined) };
  return {
    repository,
    client,
    importer,
    service: new BostaConnectionService(repository as never, client as never, importer as never),
  };
}

describe('BostaConnectionService', () => {
  it('encrypts the key and the webhook secret, and returns the secret only on connect', async () => {
    const { service, repository } = setup();
    const result = await service.connect('store-1', 'secret-api-key-123');
    const saved = repository.upsert.mock.calls[0]![0] as Record<string, string>;

    expect(saved.credentialCiphertext).not.toContain('secret-api-key-123');
    expect(decryptSecret(saved.credentialCiphertext)).toBe('secret-api-key-123');
    expect(decryptSecret(saved.webhookSecretCiphertext)).toBe(result.webhook.headerValue);
    expect(result.webhook.url).toContain(`/v1/integrations/bosta/webhooks/${saved.webhookToken}`);
    expect(result.verification).toBe('VERIFIED');
    expect(JSON.stringify(result)).not.toContain('secret-api-key-123');

    const status = await service.status('store-1');
    expect(JSON.stringify(status)).not.toContain(result.webhook.headerValue!);
    expect(JSON.stringify(status)).not.toContain('secret-api-key-123');
  });

  it('is open to every store, like the other integrations', async () => {
    const { service } = setup();
    await expect(service.status('s')).resolves.toEqual({ connected: false, status: 'NOT_CONNECTED' });
    await expect(service.disconnect('s')).resolves.toEqual({ disconnected: true });
  });

  it('rotating needs an active connection and hands out a new secret', async () => {
    const { service } = setup();
    await expect(service.rotateWebhook('store-1')).rejects.toMatchObject({ statusCode: 409 });
    await service.connect('store-1', 'secret-api-key-123');
    const rotated = await service.rotateWebhook('store-1');
    expect(rotated.webhook.headerValue).toBeTruthy();
  });

  it('keeps the fee settings of a connected Bosta only', async () => {
    const { service } = setup();
    const settings = { vat: 'NONE', vatPercent: null, codFeeIncluded: null, currencyCode: null } as const;
    await expect(service.saveFees('store-1', settings)).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await service.connect('store-1', 'secret-api-key-123');
    expect(await service.saveFees('store-1', settings)).toMatchObject({ connected: true, fees: { withoutFee: 0, currencies: ['EGP', 'SAR'] } });
  });

  it('reports not connected after a disconnect', async () => {
    const { service, repository } = setup();
    repository.find.mockResolvedValueOnce({ status: 'DISCONNECTED' } as never);
    expect(await service.status('store-1')).toEqual({ connected: false, status: 'DISCONNECTED' });
  });

  it('checks the key with Bosta first, sends it only in the Authorization header, and saves nothing when Bosta says no', async () => {
    const { service, repository, client } = setup(async () => {
      throw new BostaApiError('INVALID_KEY', 401);
    });
    await expect(service.connect('store-1', 'secret-api-key-123')).rejects.toMatchObject({
      statusCode: 422,
      code: 'BOSTA_KEY_INVALID',
    });
    expect(repository.upsert).not.toHaveBeenCalled();
    const auth = client.validateKey.mock.calls[0]![0] as { headers(): Record<string, string> };
    expect(auth.headers()).toEqual({ Authorization: 'secret-api-key-123' });
  });

  it.each([
    ['FORBIDDEN', 422, 'BOSTA_KEY_FORBIDDEN'],
    ['RATE_LIMITED', 503, 'BOSTA_UNAVAILABLE'],
    ['UNAVAILABLE', 503, 'BOSTA_UNAVAILABLE'],
    ['NOT_FOUND', 502, 'BOSTA_UNEXPECTED'],
    ['UNEXPECTED', 502, 'BOSTA_UNEXPECTED'],
  ] as const)('maps a %s answer to a clear error that never repeats the key', async (kind, statusCode, code) => {
    const { service, repository } = setup(async () => {
      throw new BostaApiError(kind);
    });
    const error = await service.connect('store-1', 'secret-api-key-123').catch((e: unknown) => e as AppError);
    expect(error).toMatchObject({ statusCode, code });
    expect(String((error as AppError).message)).not.toContain('secret-api-key-123');
    expect(repository.upsert).not.toHaveBeenCalled();
  });
});
