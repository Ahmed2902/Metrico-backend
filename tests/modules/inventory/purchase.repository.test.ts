import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ open: 0, existing: null as null | { id: string }, creates: 0, findMany: vi.fn() }));
vi.mock('../../../src/lib/prisma.js', () => {
  const row = (id: string) => ({ id, supplierKey: null, supplierName: null, status: 'PLANNED', orderDate: '2026-03-01', expectedArrivalDate: null, receivedDate: null, notes: null, vatAmount: null, freightAmount: null, customsAmount: null, costsFrom: null, currencyCode: 'EGP', paymentsDeclined: false, paymentsLeftOut: 0, balanceDueRule: null, balanceDueDays: null, createdAt: new Date(0), updatedAt: new Date(0), lines: [], payments: [] });
  const stockPurchase = {
    count: async () => db.open,
    create: async () => ({ id: `new-${++db.creates}` }),
    findFirst: async ({ where }: { where: { id?: string } }) => (where.id ? row(where.id) : db.existing),
    findMany: db.findMany,
  };
  const client = { stockPurchase, stockPurchaseLine: { createMany: async () => ({}) }, stockPurchasePayment: { createMany: async () => ({}) }, $queryRaw: async () => [] };
  return { prisma: { ...client, $transaction: (work: (tx: unknown) => unknown) => work(client) } };
});

import { StockPurchaseRepository, type NewPurchase } from '../../../src/modules/inventory/purchase.repository.js';

const repository = new StockPurchaseRepository();
const input = (clientRequestId: string | null): NewPurchase => ({ clientRequestId, supplierKey: null, supplierName: null, status: 'PLANNED', orderDate: '2026-03-01', expectedArrivalDate: null, notes: null, currencyCode: 'EGP', createdByUserId: null, paymentsDeclined: false, balanceRule: null, lines: [], payments: [] });

beforeEach(() => Object.assign(db, { open: 0, existing: null, creates: 0 }));

describe('the limit on open purchases', () => {
  it('stops at 500 and writes nothing', async () => {
    db.open = 499;
    expect(await repository.create('s1', input(null))).toMatchObject({ created: true });
    db.open = 500;
    expect(await repository.create('s1', input(null))).toBeNull();
    expect(db.creates).toBe(1);
  });

  it('answers a request that was already handled, even at the limit', async () => {
    Object.assign(db, { open: 500, existing: { id: 'first' } });
    expect(await repository.create('s1', input('r1'))).toMatchObject({ created: false, row: { id: 'first' } });
    expect(db.creates).toBe(0);
  });
});

describe('payments due', () => {
  it('reads only the unpaid payments up to the day, for one store, without the lines', async () => {
    db.findMany.mockResolvedValue([{ id: 'p1', supplierName: null, status: 'ORDERED', orderDate: '2026-03-01', currencyCode: 'EGP', payments: [{ dueDate: '2026-03-05', amount: { toString: () => '5.5' }, paidDate: null }] }]);
    expect((await repository.paymentsDue('s1', '2026-03-17'))[0]!.payments[0]!.amount).toBe(5.5);
    const query = db.findMany.mock.calls[0]![0];
    expect(query.where).toMatchObject({ storeId: 's1', status: { in: ['ORDERED', 'RECEIVED'] } });
    expect(query.select).not.toHaveProperty('lines');
    expect(query.select.payments.where).toEqual({ paidDate: null, dueDate: { lte: '2026-03-17' }, amount: { gt: 0 } });
  });
});
