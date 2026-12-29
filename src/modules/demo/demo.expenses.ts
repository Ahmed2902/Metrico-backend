import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays } from '../../lib/store-dates.js';

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * What a merchant would have entered as expenses (AHM-324): a salary with its tax and insurance, one that ended, the pay of another team, rent, software once a year, a loan that is
 * cash only, and an electricity bill that is three days late because its payments are marked by hand. Each says its VAT, but without a
 * courier the electricity bill does not. Every expense starts on the
 * first day of a month, so that day is also its first period. The amounts follow the prices of the store.
 */
export async function seedDemoExpenses(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; now: Date; id: (key: string) => string; averagePrice: number; scenario: 'courier' | 'no-courier' }) {
  const { storeId, currencyCode, today, now, id, averagePrice, scenario } = input;
  // The demo store has the feature, whatever the store's own flag says.
  await client.storeFeatureFlag.create({ data: { storeId, key: 'expenses', enabled: true } });
  await client.storeFeatureFlag.create({ data: { storeId, key: 'profit-and-loss', enabled: true } });
  await client.storeFeatureFlag.create({ data: { storeId, key: 'month-closing', enabled: true } });
  await client.storeFeatureFlag.create({ data: { storeId, key: 'who-owes-what', enabled: true } });

  const groups = [
    { key: 'SALARIES', name: 'Salaries', category: 'OPERATIONS' as const },
    { key: 'RENT', name: 'Rent', category: 'OPERATIONS' as const },
    { key: 'SOFTWARE', name: 'Software', category: 'OPERATIONS' as const },
    { key: 'UTILITIES', name: 'Utilities', category: 'OPERATIONS' as const },
    { key: 'AGENCY', name: 'Agency', category: 'MARKETING' as const },
    { key: 'OTHER', name: 'Other', category: 'OTHER' as const },
  ];
  await client.expenseGroup.createMany({ data: groups.map((g) => ({ id: id(`expense-group:${g.key}`), storeId, name: g.name, nameKey: g.name.toLowerCase(), category: g.category, starterKey: g.key, createdAt: now, updatedAt: now })) });
  const departments = ['Packing', 'Customer care'];
  await client.expenseDepartment.createMany({ data: departments.map((name) => ({ id: id(`expense-department:${name}`), storeId, name, nameKey: name.toLowerCase(), createdAt: now, updatedAt: now })) });

  const firstOfMonth = (date: string) => `${date.slice(0, 7)}-01`;
  const twoMonthsAgo = firstOfMonth(addDateDays(today, -60));
  const monthAfter = firstOfMonth(addDateDays(twoMonthsAgo, 40));
  const late = addDateDays(today, -3);
  // Never in the month before: that one is closed (demo.closing.ts).
  const photosOn = [addDateDays(today, -6), firstOfMonth(today)].sort().at(-1)!;
  const expenses = [
    // One salary with its tax and insurance, paid in the month after (docs/EXPENSES.md). Without a courier its tax is not entered.
    { name: 'Packing team', notes: 'Two people, six days a week.', repeat: 'MONTHLY' as const, payDay: 28, share: scenario === 'courier' ? 1.63 : 1.78, group: 'SALARIES', department: 'Packing', vatPercent: 0, part: 'PAY' as const },
    ...(scenario === 'courier' ? [{ name: 'Packing team, income tax', repeat: 'MONTHLY' as const, payDay: 15, share: 0.15, group: 'SALARIES', department: 'Packing', vatPercent: 0, part: 'INCOME_TAX' as const, startDate: monthAfter }] : []),
    { name: 'Packing team, insurance (employee)', repeat: 'MONTHLY' as const, payDay: 15, share: 0.22, group: 'SALARIES', department: 'Packing', vatPercent: 0, part: 'EMPLOYEE_INSURANCE' as const, startDate: monthAfter },
    { name: 'Packing team, insurance (company)', repeat: 'MONTHLY' as const, payDay: 15, share: 0.375, group: 'SALARIES', department: 'Packing', vatPercent: 0, part: 'COMPANY_INSURANCE' as const, startDate: monthAfter },
    { name: 'Season helper', repeat: 'MONTHLY' as const, payDay: 28, share: 0.3, group: 'SALARIES', department: 'Packing', vatPercent: 0, part: 'PAY' as const, endDate: addDateDays(firstOfMonth(today), -1) },
    { name: 'Customer care team', repeat: 'MONTHLY' as const, payDay: 28, share: 1.5, group: 'SALARIES', department: 'Customer care', vatPercent: 0 },
    { name: 'Warehouse rent', paidTo: 'Mr. Adel', notes: 'Small unit near the ring road. The contract ends next summer.', repeat: 'MONTHLY' as const, payDay: 1, share: 1.5, group: 'RENT', department: null, vatPercent: 14 },
    { name: 'Accounting software', notes: 'One licence, paid for the whole year.', repeat: 'YEARLY' as const, payDay: 10, share: 1.2, group: 'SOFTWARE', department: null, vatPercent: 14, vatOnTop: true },
    { name: 'Van loan', paidTo: 'The bank', notes: 'Paying back the loan for the delivery van. It is not a cost, so it is not in profit.', repeat: 'MONTHLY' as const, payDay: 15, share: 0.5, group: null, department: null },
    { name: 'Electricity', repeat: 'MONTHLY' as const, payDay: Number(late.slice(8)), share: 0.3, group: 'UTILITIES', department: null, startDate: firstOfMonth(late), tracked: true, vatPercent: scenario === 'courier' ? 14 : null },
    // Late, with VAT on top: what is still to pay is above the amount as entered.
    { name: 'Store app plan', repeat: 'MONTHLY' as const, payDay: Number(late.slice(8)), share: 0.2, group: 'SOFTWARE', department: null, startDate: firstOfMonth(late), tracked: true, vatPercent: 14, vatOnTop: true },
    // Also a cost of each order there (demo.stock-losses.ts), so the list warns that packaging counts twice.
    ...(scenario === 'courier' ? [{ name: 'Boxes and tape', paidTo: 'Delta Packaging', notes: null, repeat: 'ONCE' as const, payDay: null, share: 0.1, group: 'OTHER', department: null, startDate: photosOn, endDate: photosOn, vatPercent: 14 }] : []),
    // Paid once, with something to say about it.
    { name: 'Product photos', paidTo: 'Nour Studio', notes: '12 products, 5 photos each. We can use them in ads too.', repeat: 'ONCE' as const, payDay: null, share: 0.8, group: 'AGENCY', department: null, startDate: photosOn, endDate: photosOn, vatPercent: 14 },
  ];
  for (const e of expenses) {
    const startDate = e.startDate ?? twoMonthsAgo;
    const insuranceOrTax = 'part' in e && e.part !== undefined && e.part !== 'PAY';
    const expenseId = id(`expense:${e.name}`);
    await client.expense.create({ data: { id: expenseId, storeId, kind: e.group === null ? 'CASH_ONLY' : 'EXPENSE', repeat: e.repeat, name: e.name, paidTo: 'paidTo' in e ? e.paidTo : null, notes: 'notes' in e ? e.notes : null, startDate, endDate: e.endDate ?? null, salaryId: e.part ? id(`salary:${e.name.split(',')[0]}`) : null, salaryPart: e.part ?? null, salaryNone: e.name === 'Season helper' ? ['INCOME_TAX', 'EMPLOYEE_INSURANCE', 'COMPANY_INSURANCE'] : [], coversMonth: insuranceOrTax ? 'BEFORE' : 'SAME', trackPaymentsFrom: e.tracked ? startDate : null, vatPercent: e.vatPercent ?? null, vatOnTop: e.vatOnTop ?? false, createdAt: now } });
    await client.expenseVersion.create({
      data: { id: id(`expense-version:${e.name}`), storeId, expenseId, version: 1, fromDate: startDate, fromPeriodStart: insuranceOrTax ? twoMonthsAgo : startDate, amount: round(averagePrice * e.share), currencyCode, payDay: e.payDay, groupId: e.group && id(`expense-group:${e.group}`), departmentId: e.department && id(`expense-department:${e.department}`), createdAt: now },
    });
  }
}
