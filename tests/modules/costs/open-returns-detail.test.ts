import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ order: { count: vi.fn(), findMany: vi.fn() }, returnSetting: { findUnique: vi.fn() } }));
vi.mock('../../../src/lib/prisma.js', () => ({ prisma: db }));

const { ReturnsRepository } = await import('../../../src/modules/costs/returns.repository.js');
const { ReturnsService } = await import('../../../src/modules/costs/returns.service.js');

const CUSTOMER = /customer|email|phone|address|firstName|lastName/i;

describe('the open returns beside the return losses of the profit and loss', () => {
  beforeEach(() => {
    db.order.count.mockResolvedValue(1);
    // A row that carries more than was asked for: none of it may reach the answer.
    db.order.findMany.mockResolvedValue([
      { id: 'o1', name: '#1001', shopifyCreatedAt: new Date('2026-03-02T10:00:00Z'), currencyCode: 'EGP', email: 'a@example.test', customer: { firstName: 'A' }, lineItems: [{ title: 'T', sku: null, refundLines: [{ quantity: 2, restocked: false }] }], refunds: [] },
    ]);
  });

  it('asks for no customer field and answers with the order only', async () => {
    const repository = new ReturnsRepository();
    vi.spyOn(repository, 'storeInfo').mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } as never);
    const service = new ReturnsService(repository);

    const answer = await service.oldestOpenReturns('s', { from: '2026-03-01', to: '2026-03-31' }, 100);

    expect(JSON.stringify(db.order.findMany.mock.calls[0]![0].select)).not.toMatch(CUSTOMER);
    expect(answer).toEqual({ openTotal: 1, open: [{ orderId: 'o1', orderName: '#1001', returnedUnits: 2, date: '2026-03-02' }] });
  });

  it('lists only the orders that still need an answer when the store counts returns as back in stock', async () => {
    db.returnSetting.findUnique.mockResolvedValue({ backInStockUnlessLost: true, updatedAt: new Date() });
    const repository = new ReturnsRepository();
    vi.spyOn(repository, 'storeInfo').mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } as never);
    await new ReturnsService(repository).oldestOpenReturns('s', { from: '2026-03-01', to: '2026-03-31' }, 100);
    expect(db.order.findMany.mock.calls.at(-1)![0].where.courierShipments).toHaveProperty('some');
  });
});
