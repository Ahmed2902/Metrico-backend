import { describe, expect, it } from 'vitest';
import { LostStuckRepository } from '../../../src/modules/shipments/lost-stuck.repository.js';

// The query runs against a real database so a wrong filter is caught here, not in production.
describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('LostStuckRepository (database)', () => {
  it('runs for a store with no shipments', async () => {
    const repository = new LostStuckRepository();
    expect(await repository.candidates('11111111-1111-4111-8111-111111111111', new Date())).toEqual([]);
    expect(await repository.courierConnected('11111111-1111-4111-8111-111111111111')).toBe(false);
  });
});
