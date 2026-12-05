import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { decryptSecret } from '../../../src/modules/integrations/index.js';
import { BostaConnectionService } from '../../../src/modules/bosta/connection/bosta-connection.service.js';

function setup(enabled = true) {
  const rows: Record<string, unknown>[] = [];
  const repository = {
    find: vi.fn(async () => rows[0] ?? null),
    upsert: vi.fn(async (input: Record<string, string>) => {
      rows[0] = { ...input, status: 'ACTIVE', createdAt: new Date(), lastSyncedAt: null };
      return rows[0];
    }),
    rotateWebhook: vi.fn(async () => rows.length === 1),
    disconnect: vi.fn(async () => true),
  };
  const flags = { isEnabled: vi.fn(async () => enabled) };
  return {
    repository,
    flags,
    service: new BostaConnectionService(repository as never, flags as never),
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
    expect(result.verification).toBe('UNVERIFIED');
    expect(JSON.stringify(result)).not.toContain('secret-api-key-123');

    const status = await service.status('store-1');
    expect(JSON.stringify(status)).not.toContain(result.webhook.headerValue!);
    expect(JSON.stringify(status)).not.toContain('secret-api-key-123');
  });

  it('is hidden while the bosta-integration flag is off, except for disconnect', async () => {
    const { service } = setup(false);
    await expect(service.status('s')).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.connect('s', 'secret-api-key-123')).rejects.toBeInstanceOf(AppError);
    await expect(service.rotateWebhook('s')).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.disconnect('s')).resolves.toEqual({ disconnected: true });
  });

  it('rotating needs an active connection and hands out a new secret', async () => {
    const { service } = setup();
    await expect(service.rotateWebhook('store-1')).rejects.toMatchObject({ statusCode: 409 });
    await service.connect('store-1', 'secret-api-key-123');
    const rotated = await service.rotateWebhook('store-1');
    expect(rotated.webhook.headerValue).toBeTruthy();
  });

  it('reports not connected after a disconnect', async () => {
    const { service, repository } = setup();
    repository.find.mockResolvedValueOnce({ status: 'DISCONNECTED' } as never);
    expect(await service.status('store-1')).toEqual({ connected: false, status: 'DISCONNECTED' });
  });
});
