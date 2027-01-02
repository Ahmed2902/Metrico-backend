import { vi } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { CashForecastService } from '../../../src/modules/business-performance/cash-forecast.service.js';
import { GuardrailsService } from '../../../src/modules/business-performance/guardrails.service.js';
import { MoneyService, moneyQuerySchema } from '../../../src/modules/business-performance/money.service.js';
import { MonthPaceService } from '../../../src/modules/business-performance/month-pace.service.js';
import { WhatIfService, whatIfQuerySchema } from '../../../src/modules/business-performance/what-if.service.js';
import { ExpenseReadService } from '../../../src/modules/costs/expense-read.service.js';
import { firstVersion, type PlanInput, type StoredPayment } from '../../../src/modules/costs/expense-schedule.js';
import type { ExpenseRow } from '../../../src/modules/costs/expense.repository.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';

/**
 * A store with a fixed set of the costs that existed before expenses (AHM-324): versions, an ended cost, a removed one-off, two
 * other currencies (USD has a rate, EUR has none) and a cost that starts later. Every reader of those costs runs on it, with the
 * real services and stubbed records. Today is 20 March 2026 in Cairo.
 */
export const TODAY = '2026-03-20';
export const STORE = 's1';
const NOW = () => new Date(`${TODAY}T10:00:00Z`);

const fixed = (costKey: string, version: number, startMonth: string, endMonth: string | null, amount: number, over: object = {}) => ({ id: `${costKey}-${version}`, costKey, version, name: costKey, category: 'OPERATIONS', amount, currencyCode: 'EGP', startMonth, endMonth, notes: null, createdAt: new Date(`${startMonth}-01T00:00:00Z`), createdByUserId: null, ...over });
const oneOff = (id: string, expenseDate: string, amount: number, over: object = {}) => ({ id, name: id, category: 'OTHER', amount, currencyCode: 'EGP', expenseDate, notes: null, createdAt: new Date(`${expenseDate}T00:00:00Z`), createdByUserId: null, voidedAt: null as Date | null, ...over });

export const OLD_FIXED = [
  fixed('salaries', 1, '2025-06', '2026-02', 25000.01),
  fixed('salaries', 2, '2026-03', null, 27500.5),
  fixed('rent', 1, '2025-01', null, 9300),
  fixed('ended', 1, '2025-01', '2026-02', 1234.56, { category: 'OTHER' }),
  fixed('hosting', 1, '2026-01', null, 99.99, { category: 'MARKETING', currencyCode: 'USD' }),
  fixed('later', 1, '2026-04', null, 777.77),
];
export const OLD_ONE_OFFS = [
  oneOff('photoshoot', '2026-03-15', 1500.5, { category: 'MARKETING' }),
  oneOff('repair', '2026-02-11', 333.33),
  oneOff('usd-tool', '2026-03-02', 20, { currencyCode: 'USD' }),
  oneOff('removed', '2026-03-05', 9999, { voidedAt: new Date('2026-03-06T00:00:00Z') }),
  oneOff('later-one-off', '2026-04-02', 450),
];
/** Only read by the second store: a cost that cannot be converted. */
export const NO_RATE_FIXED = fixed('euro', 1, '2026-01', null, 50, { currencyCode: 'EUR' });

type FixedRow = (typeof OLD_FIXED)[number];
type OneOffRow = (typeof OLD_ONE_OFFS)[number];
export const convert = async (amount: number, from: string, _to: string, date: string) => (from === 'USD' ? { amount: Math.round(amount * 50.25 * 100) / 100, rate: '50.25', rateDate: date, quality: 'FRESH' } : { unavailable: 'NO_RATE' });

export function costRepository(rows: { fixed?: FixedRow[]; oneOffs?: OneOffRow[]; currency?: string } = {}) {
  const fixedRows = rows.fixed ?? OLD_FIXED;
  const oneOffRows = rows.oneOffs ?? OLD_ONE_OFFS;
  return {
    storeInfo: async () => ({ currencyCode: rows.currency ?? 'EGP', ianaTimezone: 'Africa/Cairo' }),
    fixedOverlapping: async (_store: string, from: string, to: string) => fixedRows.filter((r) => r.startMonth <= to && (r.endMonth === null || r.endMonth >= from)),
    oneOffs: async (_store: string, from: string, to: string, includeVoided = false) => oneOffRows.filter((r) => r.expenseDate >= from && r.expenseDate <= to && (includeVoided || r.voidedAt === null)),
  };
}

/** The flag `expenses` is off. */
export const NO_LOSSES = { charges: async () => [] };
export const NO_EXPENSES = { enabled: async () => false, charges: async () => null, cash: async () => null, isMoved: async () => false };

/** Every reader of costs over one cost service. */
export function costReaders(operating: OperatingCostService) {
  const zero = { amount: 0, known: 1, total: 1 };
  const spend = (from: string, to: string) => {
    const days = [];
    for (let date = from; date <= to; date = addDateDays(date, 1)) if (date <= TODAY) days.push({ date, provider: 'META', amount: 120.25, unavailable: 0 });
    return days;
  };
  const money = new MoneyService(
    { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), courierCash: async () => [], vatInPrices: async () => ({ orders: 0, amount: 0 }), firstOrderAt: async () => null, gatewayCash: async () => ({ connected: false, rows: [] }) } as never,
    { returnLossByDay: async () => ({ days: new Map(), pending: 0 }) } as never,
    undefined,
    undefined,
    operating,
    { dailySpend: async (_store: string, from: string, to: string) => ({ connectedProviders: ['META'], accountCount: 1, syncedAt: NOW(), blocked: null, channels: [], days: spend(from, to) }) } as never,
    NOW,
    undefined,
    { isEnabled: async () => false } as never,
  );
  vi.spyOn(money, 'orderLevel').mockImplementation(async (_store, from, to) => {
    const rows = [];
    for (let date = from; date <= to; date = addDateDays(date, 1)) {
      if (date > TODAY) break;
      const gross = 3000 + Number(date.slice(8)) * 10;
      rows.push({ orderId: date, date, gaps: { unitsWithoutCost: 0, unreadableLines: 0, refundsWithoutProduct: 0 }, returnLossUnknown: false, returnLossRecognised: 0, returnShipping: undefined, money: { date, grossSales: { amount: gross, known: 1, total: 1 }, discounts: zero, refunds: zero, shippingCharged: zero, shippingCost: { amount: 45, known: 1, total: 1 }, shippingSource: 'MERCHANT_RULE', paymentFeesActual: { amount: 0, known: 0, total: 0 }, paymentFeesEstimated: { amount: 12.5, known: 1, total: 1 }, cogsUnit: { amount: 900, known: 1, total: 1 }, cogsCustom: { amount: 0, known: 0, total: 0 }, otherCosts: {}, otherCostsUnknown: 0, otherCostsTotal: 0 } });
    }
    return { rows, shipping: { courierConnected: false, rows: [] }, counts: { total: rows.length, cancelled: 0, otherCurrency: 0, counted: rows.length }, truncated: false } as never;
  });

  const goals = { monthlyRevenueTarget: 100_000, targetMarginPercent: 20, minCashPosition: 5000 };
  const brain = { read: async () => ({ sections: { GOALS: { value: goals } } }) } as never;
  const orders = Array.from({ length: 28 }, (_, i) => addDateDays(TODAY, i - 28)).map((date) => ({ orderId: date, createdAt: new Date(`${date}T10:00:00Z`), financialStatus: 'PAID', total: 3100, refunds: [], gatewayKeys: ['paymob'], shipments: [] }));
  const forecast = (balance: { amount: number; asOfDate: string } | null = { amount: 40_000, asOfDate: '2026-03-18' }) =>
    new CashForecastService(
      { firstOrderAt: async () => new Date('2025-01-01T10:00:00Z'), orders: async () => ({ rows: orders, truncated: false }), paidThroughGateway: async () => new Set(), refunds: async () => ({ rows: [], truncated: false }) } as never,
      { storeSettings: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), courierConnection: async () => null } as never,
      { settings: async () => ({ codPayoutDelayDays: 7, cardPayoutDelayDays: 2, lowCashLevel: 500 }), current: async () => (balance === null ? null : { ...balance, currency: 'EGP' }) } as never,
      money,
      operating,
      { outstanding: async () => [], hasAny: async () => true, paidSince: async () => [{ amount: 700, currencyCode: 'EGP', paidDate: '2026-03-19' }] } as never,
      { read: async () => ({ suppliers: [], truncated: null }) } as never,
      async (amount: number, from: string, to: string) => (from === to ? amount : null),
      NOW,
    );
  return {
    operating,
    money: (query: object) => money.read(STORE, moneyQuerySchema.parse({ days: '30', ...query })),
    // At the end of the store's day (Cairo, UTC+2), so no part of today is projected: that is not about costs.
    monthPace: () => new MonthPaceService(money, brain, () => new Date(`${TODAY}T21:59:59.999Z`), operating).read(STORE),
    whatIf: () => new WhatIfService(money, undefined as never).read(STORE, whatIfQuerySchema.parse({ from: '2026-02-01', to: '2026-03-20', price: '900' })),
    scenarios: () => new WhatIfService(money, undefined as never).readScenarios(STORE, { from: '2026-03-01', to: TODAY, days: 20 }, [{ label: 'a', overrides: {}, adTarget: { kind: 'netProfit', value: 5000 } }]),
    guardrails: () => new GuardrailsService(money, brain, undefined as never, NOW, undefined as never).read(STORE, { from: '2026-03-01', to: TODAY, days: 20 }),
    forecast: (query: object = {}, balance?: { amount: number; asOfDate: string } | null) => forecast(balance).read(STORE, { weeks: 6, includeSuggested: false, adSpendChangePercent: 0, ...query }),
  };
}
export type CostReaders = ReturnType<typeof costReaders>;

/** Every answer the golden values hold, in full. */
export async function allAnswers(readers: CostReaders) {
  return {
    operatingYear: await readers.operating.operating(STORE, { from: '2025-12-15', to: '2026-04-30', days: 1 }),
    moneyByDay: await readers.money({ from: '2026-02-20', to: TODAY, groupBy: 'day' }),
    moneyByMonth: await readers.money({ from: '2026-01-10', to: '2026-04-30', groupBy: 'month' }),
    monthPace: await readers.monthPace(),
    whatIf: await readers.whatIf(),
    scenarios: await readers.scenarios(),
    guardrails: await readers.guardrails(),
    forecast: await readers.forecast(),
    forecastWithoutBalance: await readers.forecast({ weeks: 13 }, null),
  };
}

// --- expenses on the same store -----------------------------------------------------------------------------------------

export const GROUPS = [
  { id: 'g-salaries', name: 'Salaries', nameKey: 'salaries', category: 'OPERATIONS' as const, starterKey: 'SALARIES', archivedAt: null },
  { id: 'g-agency', name: 'Agency', nameKey: 'agency', category: 'MARKETING' as const, starterKey: 'AGENCY', archivedAt: null },
];
export const DEPARTMENTS = [{ id: 'd-x', name: 'Department X', nameKey: 'department x', archivedAt: null }];

let next = 0;
/** An expense as the database gives it. */
export function expense(over: Partial<PlanInput> & Partial<Pick<ExpenseRow, 'id' | 'name' | 'kind' | 'trackPaymentsFrom' | 'payments' | 'replacesFixedCostKey' | 'replacesFromMonth' | 'voidedAt'>> = {}): ExpenseRow {
  const { repeat = 'MONTHLY', coversMonth = 'SAME', startDate = '2026-01-01', endDate = null, amount = 5000, currencyCode = 'EGP', payDay = ['MONTHLY', 'QUARTERLY', 'YEARLY'].includes(repeat) ? 28 : null, groupId = 'g-salaries', departmentId = null, ...rest } = over;
  const versions = [firstVersion({ repeat, coversMonth, startDate, endDate, amount, currencyCode, payDay, groupId, departmentId })];
  next += 1;
  return { id: `e${next}`, name: `Expense ${next}`, kind: 'EXPENSE', repeat, coversMonth, startDate, endDate, trackPaymentsFrom: null, versions, payments: [], paidTo: null, notes: null, clientRequestId: null, replacesFixedCostKey: null, replacesFromMonth: null, voidedAt: null, createdAt: NOW(), versionDates: [], ...rest };
}
export const stored = (periodStart: string, over: Partial<StoredPayment> = {}): StoredPayment => ({ periodStart, plannedAmount: null, skipped: false, paidDate: null, paidAmount: null, ...over });

/** The real reader with the flag on, over these expenses. The filters are the ones the database applies. */
export function withExpenses(rows: ExpenseRow[], today = TODAY) {
  const kept = rows.filter((r) => r.voidedAt === null);
  const repository = {
    storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
    between: async (_store: string, startedBy: string, notEndedBefore: string) => kept.filter((r) => r.startDate <= startedBy && (r.endDate === null || r.endDate >= notEndedBefore)),
    forCash: async (_store: string, since: string) => kept.filter((r) => r.endDate === null || r.endDate >= since || r.trackPaymentsFrom !== null || r.payments.some((p) => p.paidDate !== null && p.paidDate >= since)),
    movedCosts: async () => new Map(kept.flatMap((r) => (r.replacesFixedCostKey ? [[r.replacesFixedCostKey, r.replacesFromMonth!] as const] : []))),
    groups: async () => GROUPS,
    departments: async () => DEPARTMENTS,
  };
  return new ExpenseReadService(repository, { isEnabledOrThrow: async () => true }, () => convert, () => new Date(`${today}T10:00:00Z`));
}
export const serviceWith = (rows: ExpenseRow[], over: Parameters<typeof costRepository>[0] = {}, today = TODAY) => new OperatingCostService(costRepository(over) as never, () => new Date(`${today}T10:00:00Z`), convert, withExpenses(rows, today), NO_LOSSES);
