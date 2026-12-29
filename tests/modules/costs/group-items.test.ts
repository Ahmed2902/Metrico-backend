import { describe, expect, it } from 'vitest';

import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';

describe('the costs of one group', () => {
  it('a cost that cannot be converted keeps its days and has no amount', async () => {
    const service = new OperatingCostService(
      {
        storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
        fixedOverlapping: async () => [{ costKey: 'rent', name: 'Rent', category: 'RENT', amount: 100, currencyCode: 'USD', startMonth: '2026-03', endMonth: null }],
        oneOffs: async () => [],
      } as never,
      () => new Date('2026-04-10T12:00:00Z'),
      async () => ({ unavailable: 'NO_RATE' }) as never,
      { enabled: async () => false, charges: async () => null, cash: async () => null, isMoved: async () => false } as never,
      { charges: async () => [] },
    );
    expect(await service.groupItems('s', { from: '2026-03-01', to: '2026-03-31' }, 'OLDER:RENT')).toEqual([{ id: 'rent', name: 'Rent', amount: null, knownAmount: 0, days: 31 }]);
  });
});
