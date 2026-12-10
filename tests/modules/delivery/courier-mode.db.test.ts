import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { courierModeService } from '../../../src/modules/delivery/courier-mode.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

afterEach(async () => {
  for (const id of storeIds.splice(0)) {
    await prisma.courierConnection.deleteMany({ where: { storeId: id } });
    await prisma.store.delete({ where: { id } });
  }
});

describeDatabase('courier mode (AHM-203)', () => {
  it('flips to bosta with an active connection and back to none after disconnect, keeping the row', async () => {
    const unique = randomUUID();
    const store = await prisma.store.create({
      data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Mode test', myshopifyDomain: `mode-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
    });
    storeIds.push(store.id);
    expect(await courierModeService.get(store.id)).toBe('none');

    const connection = await prisma.courierConnection.create({ data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'x' } });
    expect(await courierModeService.get(store.id)).toBe('bosta');

    await prisma.courierConnection.update({ where: { id: connection.id }, data: { status: 'REAUTH_REQUIRED' } });
    expect(await courierModeService.get(store.id)).toBe('bosta');

    await prisma.courierConnection.update({ where: { id: connection.id }, data: { status: 'DISCONNECTED' } });
    expect(await courierModeService.get(store.id)).toBe('none');
    expect(await prisma.courierConnection.count({ where: { storeId: store.id } })).toBe(1);
  });
});
