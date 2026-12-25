import { describe, expect, it } from 'vitest';

import { resolveReturnLoss, type ReturnLossEntry } from '../../../src/modules/costs/return-loss.js';
import { returnCostInputSchema } from '../../../src/modules/costs/returns.schema.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';

/**
 * `GET /costs/returns/open` leaves out every order with a recorded cost. That is right only while a recorded cost always makes
 * the return loss known. The two writers of that table are the merchant and the courier sync: neither can store a cost without
 * an amount or without evidence, so an order can never be Unknown for Money and missing from the list.
 */
const stored: Array<{ component: string; amount: unknown; currencyCode: string; evidenced: boolean; confirmedAt: Date | null; eventId: string; orderId: string }> = [];
const repository = {
  storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'UTC' }),
  order: async () => ({ id: 'o', currencyCode: 'EGP' }),
  orderBelongsToStore: async () => true,
  createCostOnce: async (data: (typeof stored)[number]) => {
    stored.push(data);
    return { row: data, created: true };
  },
};
/** Only the writing is under test, not the answer that is read back after it. */
class Writers extends ReturnsService {
  override orderReturn = async () => ({}) as never;
}
const service = new Writers(repository as never, {} as never, () => new Date('2026-03-09T12:00:00Z'));

const statusOf = (row: (typeof stored)[number]) =>
  resolveReturnLoss({
    unitCost: 10, quantity: 1, currency: 'EGP', condition: 'UNINSPECTED',
    costs: [{ component: row.component, amount: row.amount as number, currency: row.currencyCode, evidenced: row.evidenced, confirmed: row.confirmedAt !== null, eventId: row.eventId } satisfies ReturnLossEntry],
  }).returnLoss.status;

describe('a recorded return cost always makes the return loss known', () => {
  it('from the merchant, confirmed or not, and from the courier', async () => {
    for (const body of [{ amount: 40 }, { amount: 0 }, { amount: 40, confirmed: false }, { amount: 0, confirmed: false }])
      await service.addCost('s', 'u', 'o', returnCostInputSchema.parse({ component: 'HANDLING', reference: 'INV-1', ...body }));
    await service.recordCourierCharge('s', { orderId: 'o', eventId: 'leg-1', component: 'RETURN_SHIPPING', amount: 35, currencyCode: 'EGP', reference: 'BOSTA-1', confirmedAt: new Date('2026-03-09T00:00:00Z') });
    expect(stored).toHaveLength(5);
    for (const row of stored) {
      expect(row).toMatchObject({ evidenced: true, amount: expect.any(Number) });
      expect(['KNOWN', 'PENDING_CONFIRMATION']).toContain(statusOf(row));
    }
  });

  it('a cost without an amount or a reference is refused before it is stored', () => {
    for (const bad of [{ reference: 'INV-1' }, { amount: null, reference: 'INV-1' }, { amount: 40 }]) expect(returnCostInputSchema.safeParse({ component: 'HANDLING', ...bad }).success).toBe(false);
  });
});
