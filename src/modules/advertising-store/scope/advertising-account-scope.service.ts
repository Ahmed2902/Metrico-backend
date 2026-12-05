import type { AdvertisingProvider } from '../../../generated/prisma/client.js';
import { AppError } from '../../../errors/app-error.js';
import {
  advertisingAccountScopeRepository,
  type AdvertisingAccountScopeRepository,
} from './advertising-account-scope.repository.js';

export interface AdvertisingAccountScope {
  id: string;
  providerEntityId: string;
  name: string;
  currency: string | null;
  timezone: string | null;
  status: string | null;
}

/**
 * Resolves canonical paid-media accounts only after intersecting them with the merchant-selected
 * external account ids for the current store/provider. A canonical UUID is never trusted by itself.
 */
export class AdvertisingAccountScopeService {
  constructor(
    private readonly repository: AdvertisingAccountScopeRepository = advertisingAccountScopeRepository,
  ) {}

  async resolve(input: {
    storeId: string;
    provider: AdvertisingProvider;
    selectedAccountExternalIds: string[];
    accountId?: string;
  }): Promise<AdvertisingAccountScope[]> {
    if (input.selectedAccountExternalIds.length === 0) {
      if (input.accountId) {
        throw new AppError(
          'Advertising account is not selected for this store and provider',
          400,
          'ADVERTISING_ACCOUNT_NOT_SELECTED',
        );
      }
      return [];
    }

    const accounts = await this.repository.findSelectedAccounts(input);

    if (input.accountId && accounts.length === 0) {
      throw new AppError(
        'Advertising account is not selected for this store and provider',
        400,
        'ADVERTISING_ACCOUNT_NOT_SELECTED',
      );
    }
    return accounts;
  }
}

export const advertisingAccountScopeService = new AdvertisingAccountScopeService();
