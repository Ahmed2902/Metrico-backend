import type { AdvertisingProvider } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';

export class AdvertisingAccountScopeRepository {
  findSelectedAccounts(input: {
    storeId: string;
    provider: AdvertisingProvider;
    selectedAccountExternalIds: string[];
    accountId?: string;
  }) {
    return prisma.advertisingAccount.findMany({
      where: {
        storeId: input.storeId,
        provider: input.provider,
        providerEntityId: { in: input.selectedAccountExternalIds },
        ...(input.accountId ? { id: input.accountId } : {}),
      },
      select: {
        id: true,
        providerEntityId: true,
        name: true,
        currency: true,
        timezone: true,
        status: true,
      },
      orderBy: [{ name: 'asc' }, { providerEntityId: 'asc' }],
    });
  }
}

export const advertisingAccountScopeRepository = new AdvertisingAccountScopeRepository();
