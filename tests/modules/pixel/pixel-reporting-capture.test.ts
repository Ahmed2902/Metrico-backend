import { afterEach, expect, it, vi } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import { PixelRepository } from '../../../src/modules/pixel/pixel.repository.js';
import { CAPI_ENABLED } from '../../../src/modules/conversion-delivery/release-policy.js';

afterEach(() => vi.restoreAllMocks());

it('keeps native attribution capture independent of disabled conversion destinations', async () => {
  expect(CAPI_ENABLED).toBe(false);
  const connection = vi
    .spyOn(prisma.store, 'findFirst')
    .mockResolvedValue({ id: 'store-a' } as never);
  const destination = vi.spyOn(prisma.conversionDestination, 'findFirst');
  await expect(new PixelRepository().permitsNativeAdvertisingCapture('store-a')).resolves.toBe(
    true,
  );
  expect(destination).not.toHaveBeenCalled();
  expect(connection).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: 'store-a',
        shopifyConnection: { is: { status: 'ACTIVE' } },
      }),
    }),
  );
  connection.mockResolvedValue(null);
  await expect(new PixelRepository().permitsNativeAdvertisingCapture('store-a')).resolves.toBe(
    false,
  );
});

it('requires this store’s completed Windsor authorization and active Shopify installation', async () => {
  const connection = vi.spyOn(prisma.windsorMetaConnection, 'findUnique').mockResolvedValue({
    authorizedAt: new Date(),
    accountId: '111',
    store: { shopifyConnection: { status: 'ACTIVE' } },
  } as never);
  const repository = new PixelRepository();
  await expect(repository.permitsWindsorAdvertisingCapture('store-a')).resolves.toBe(true);
  connection.mockResolvedValue({
    authorizedAt: null,
    accountId: '111',
    store: { shopifyConnection: { status: 'ACTIVE' } },
  } as never);
  await expect(repository.permitsWindsorAdvertisingCapture('store-a')).resolves.toBe(false);
  connection.mockResolvedValue({
    authorizedAt: new Date(),
    accountId: '111',
    store: { shopifyConnection: { status: 'DISCONNECTED' } },
  } as never);
  await expect(repository.permitsWindsorAdvertisingCapture('store-a')).resolves.toBe(false);
});
