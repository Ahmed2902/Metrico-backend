import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => {
  const model = () => ({ findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), upsert: vi.fn() });
  return { order: model(), paymentGatewayTransaction: model(), refundTransaction: model(), cashBalance: model(), cashSettings: model(), stockPurchasePayment: model() };
});
vi.mock('../../../src/lib/prisma.js', () => ({ prisma: db }));

import { CashForecastRepository } from '../../../src/modules/business-performance/cash-forecast.repository.js';
import { CashSettingsRepository } from '../../../src/modules/business-performance/cash-settings.repository.js';
import { orderCashCosts, recordedReturnShipping, unknownCashCosts } from '../../../src/modules/business-performance/money-inputs.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';
import { knownValue, measure, unknownValue, type OrderMoney } from '../../../src/modules/business-performance/money-statement.js';
import { StockPurchaseRepository } from '../../../src/modules/inventory/purchase.repository.js';

const money = (over: Partial<OrderMoney> = {}) =>
  ({ shippingCost: knownValue(30), paymentFeesActual: measure(), paymentFeesEstimated: knownValue(5), otherCosts: { OPERATIONS: 3, OTHER: 2 }, otherCostsUnknown: 0, cogsUnit: knownValue(900), ...over }) as unknown as OrderMoney;

describe('an order’s cash costs', () => {
  it('are shipping, fees and other per-order costs, never the product', () => {
    expect(orderCashCosts(money())).toBe(40);
    // An unknown product cost changes nothing: it is not a weekly cash line.
    expect(orderCashCosts(money({ cogsUnit: unknownValue() }))).toBe(40);
  });
  it('are null as soon as one part is unknown', () => {
    expect(orderCashCosts(money({ shippingCost: unknownValue() }))).toBeNull();
    expect(orderCashCosts(money({ paymentFeesEstimated: unknownValue() }))).toBeNull();
    expect(orderCashCosts(money({ otherCostsUnknown: 1 }))).toBeNull();
  });
  it('say which part is unknown, so the merchant is told what to do about it', () => {
    expect(unknownCashCosts(money())).toEqual([]);
    expect(unknownCashCosts(money({ shippingCost: unknownValue(), shippingSource: 'COURIER' }))).toEqual(['COURIER_SHIPPING']);
    expect(unknownCashCosts(money({ shippingCost: unknownValue(), shippingSource: 'MERCHANT_RULE' }))).toEqual(['SHIPPING']);
    expect(unknownCashCosts(money({ shippingCost: unknownValue(), shippingSource: 'COURIER', paymentFeesEstimated: unknownValue() }))).toEqual(['COURIER_SHIPPING', 'OTHER']);
    expect(unknownCashCosts(money({ otherCostsUnknown: 1 }))).toEqual(['OTHER']);
  });
  it('take only confirmed return shipping, and no other return loss', () => {
    const cost = (over = {}) => ({ component: 'RETURN_SHIPPING', amount: 12, currency: 'EGP', evidenced: true, confirmed: true, ...over });
    expect(recordedReturnShipping([cost(), cost({ amount: -2 }), cost({ component: 'HANDLING' }), cost({ confirmed: false })], 'EGP')).toBe(10);
    expect(recordedReturnShipping([cost({ component: 'RESTOCKING' })], 'EGP')).toBeUndefined();
    expect(recordedReturnShipping([cost({ currency: 'USD' })], 'EGP')).toBeNull();
    expect(recordedReturnShipping([cost({ evidenced: false })], 'EGP')).toBeNull();
  });
});

describe('MoneyService.cashInputs', () => {
  it('adds the ad channels of a day, and a day with one unknown is unknown', async () => {
    const settings = { currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', getsVatBack: true, adBillVats: [{ provider: 'META', percent: 14 }] };
    const service = new MoneyService({ storeSettings: vi.fn().mockResolvedValue(settings) } as never, undefined, undefined, undefined, undefined, {
      dailySpend: vi.fn().mockResolvedValue({ blocked: null, accountCount: 2, syncedAt: new Date('2026-03-02T01:00:00Z'), days: [
        { date: '2026-03-01', provider: 'META', amount: 10, unavailable: 0 }, { date: '2026-03-01', provider: 'TIKTOK', amount: 5, unavailable: 0 },
        { date: '2026-03-02', provider: 'META', amount: 10, unavailable: 1 }, { date: '2026-03-02', provider: 'TIKTOK', amount: 5, unavailable: 0 },
      ] }),
    } as never);
    const level = vi.spyOn(service, 'orderLevel').mockResolvedValue({ rows: [{ orderId: 'o1', date: '2026-03-01', money: money(), returnShipping: undefined }], counts: { otherCurrency: 2 }, truncated: false } as never);
    const inputs = await service.cashInputs('s1', { ordersFrom: '2026-02-01', adsFrom: '2026-02-20', to: '2026-03-02' }, 'EGP');
    // Meta's bill has 14% VAT on top. It leaves the bank, also for a business that gets it back later.
    expect([...inputs.adSpend]).toEqual([['2026-03-01', 16.4], ['2026-03-02', null]]);
    expect(inputs).toMatchObject({ truncated: false, otherCurrency: 2, adSpendBlocked: false, adsSyncedAt: new Date('2026-03-02T01:00:00Z') });
    expect(inputs.orders.get('o1')).toEqual({ date: '2026-03-01', costs: 40, unknownCosts: [], returnShipping: undefined });
    expect(level).toHaveBeenCalledExactlyOnceWith('s1', '2026-02-01', '2026-03-02', 'EGP');
  });
});

describe('the cash repositories stay inside the store', () => {
  const [from, to] = [new Date('2026-02-01T00:00:00Z'), new Date('2026-03-01T00:00:00Z')];
  beforeEach(() => vi.clearAllMocks());

  it('filters every read by the store, and leaves out test, cancelled and foreign-currency orders', async () => {
    for (const model of Object.values(db)) model.findMany.mockResolvedValue([]);
    const repository = new CashForecastRepository();
    db.order.findFirst.mockResolvedValue(null);
    await Promise.all([repository.firstOrderAt('s1'), repository.orders('s1', 'EGP', from, to), repository.paidThroughGateway('s1', from), repository.refunds('s1', 'EGP', from, to)]);
    expect(db.order.findFirst.mock.calls[0]![0].where).toMatchObject({ storeId: 's1' });
    expect(db.order.findMany.mock.calls[0]![0].where).toEqual({ storeId: 's1', currencyCode: 'EGP', isTest: false, cancelledAt: null, shopifyCreatedAt: { gte: from, lte: to } });
    expect(db.paymentGatewayTransaction.findMany.mock.calls[0]![0].where).toMatchObject({ storeId: 's1', status: 'PAID', matchStatus: 'MATCHED' });
    expect(db.refundTransaction.findMany.mock.calls[0]![0].where).toMatchObject({ status: 'SUCCESS', refund: { order: { storeId: 's1', isTest: false, cancelledAt: null, currencyCode: 'EGP' } } });
    // A payment on a purchase that was cancelled later left the bank too, so no status is filtered.
    await new StockPurchaseRepository().paidBetween('s1', '2026-03-01', '2026-03-10');
    expect(db.stockPurchasePayment.findMany.mock.calls[0]![0].where).toEqual({ storeId: 's1', paidDate: { gt: '2026-03-01', lte: '2026-03-10' } });
  });

  it('writes only what was sent, under the store, and keeps the currency of an untouched level', async () => {
    const repository = new CashSettingsRepository();
    db.cashSettings.upsert.mockResolvedValue({});
    await repository.saveSettings('s1', 'u1', 'EGP', { codPayoutDelayDays: 7 });
    expect(db.cashSettings.upsert.mock.calls[0]![0]).toEqual({ where: { storeId: 's1' }, create: { storeId: 's1', codPayoutDelayDays: 7, updatedByUserId: 'u1', currencyCode: 'EGP' }, update: { codPayoutDelayDays: 7, updatedByUserId: 'u1' } });
    await repository.saveSettings('s1', 'u1', 'EGP', { lowCashLevel: 500 });
    expect(db.cashSettings.upsert.mock.calls[1]![0].update).toEqual({ lowCashLevel: 500, currencyCode: 'EGP', updatedByUserId: 'u1' });
    db.cashBalance.findMany.mockResolvedValue([]);
    await repository.balances('s1', 1);
    expect(db.cashBalance.findMany.mock.calls[0]![0]).toMatchObject({ where: { storeId: 's1' }, take: 1, orderBy: [{ asOfDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] });
  });
});
