import { describe, expect, it } from 'vitest';

import { endOfPart, insuranceOn, monthOfEnd, salaryCreateSchema, salaryParts, startOfPart } from '../../../src/modules/costs/salary.js';

describe('a salary typed once (AHM-330)', () => {
  it('splits the gross into its parts, with the company share on top', () => {
    expect(salaryParts({ gross: 10_000, incomeTax: 450.5, employeeInsurance: 1100, companyInsurance: 1875 }, 100)).toEqual({ parts: { PAY: 8449.5, INCOME_TAX: 450.5, EMPLOYEE_INSURANCE: 1100, COMPANY_INSURANCE: 1875 }, total: 11_875, notEntered: [], none: [] });
    // 0 is an answer, null is not one.
    expect(salaryParts({ gross: 3000, incomeTax: null, employeeInsurance: 0, companyInsurance: null }, 100)).toMatchObject({ parts: { PAY: 3000 }, total: 3000, notEntered: ['INCOME_TAX', 'COMPANY_INSURANCE'], none: ['EMPLOYEE_INSURANCE'] });
  });

  it('works out the insurance between the lowest and the highest wage, and says when its rates are of another year', () => {
    const on = (wage: number, over = {}, today = '2026-03-10') => insuranceOn({ wage, ...over }, 'EGP', 100, today);
    expect(on(10_000)).toMatchObject({ insuredWage: 10_000, employeeInsurance: 1100, companyInsurance: 1875, rates: { year: 2026, outOfDate: false } });
    expect(on(50_000)).toMatchObject({ insuredWage: 16_700, employeeInsurance: 1837, companyInsurance: 3131.25 });
    expect(on(1000)).toMatchObject({ insuredWage: 2700, employeeInsurance: 297 });
    expect(on(10_000, { employeePercent: 5 })).toMatchObject({ employeeInsurance: 500, companyInsurance: 1875 });
    expect(on(10_000, {}, '2027-01-01')?.rates?.outOfDate).toBe(true);
    expect(insuranceOn({ wage: 100 }, 'USD', 100, '2026-03-10')).toBeNull();
    expect(insuranceOn({ wage: 100, employeePercent: 7.65, companyPercent: 7.65 }, 'USD', 100, '2026-03-10')).toMatchObject({ insuredWage: 100, employeeInsurance: 7.65, rates: null });
  });

  it('starts and ends each part so that it covers the months worked', () => {
    expect([startOfPart('2026-12', 'SAME'), startOfPart('2026-12', 'BEFORE')]).toEqual(['2026-12-01', '2027-01-01']);
    expect([endOfPart('2026-01', 'SAME'), endOfPart('2026-01', 'BEFORE')]).toEqual(['2026-01-31', '2026-02-28']);
    expect([monthOfEnd('2026-01-31', 'SAME'), monthOfEnd('2026-02-28', 'BEFORE')]).toEqual(['2026-01', '2026-01']);
  });

  it('refuses a last month before the first, and has the usual days for tax and insurance', () => {
    const input = { name: 'Mona', gross: 1, incomeTax: null, employeeInsurance: null, companyInsurance: null, departmentId: null, paidTo: null, fromMonth: '2026-03', lastMonth: null, pay: { payDay: 28, coversMonth: 'SAME' }, trackPayments: false };
    expect(salaryCreateSchema.parse(input)).toMatchObject({ tax: { payDay: 15, coversMonth: 'BEFORE' }, insurance: { payDay: 15, coversMonth: 'BEFORE' } });
    for (const bad of [{ lastMonth: '2026-02' }, { gross: 0 }, { incomeTax: -1 }, { fromMonth: '2026-13' }, { extra: 1 }]) expect(salaryCreateSchema.safeParse({ ...input, ...bad }).success).toBe(false);
  });
});
