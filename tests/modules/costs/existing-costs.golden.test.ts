import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { allAnswers, convert, costReaders, costRepository, NO_EXPENSES, NO_RATE_FIXED, OLD_FIXED, OLD_ONE_OFFS, STORE, TODAY, NO_LOSSES } from './existing-costs.fixture.js';

/**
 * AHM-324: every total that existed before expenses stays exactly what it was. The values in existing-costs.golden.json were
 * written by the code before expenses. They are never written again to make a test pass.
 */
const FILE = new URL('./existing-costs.golden.json', import.meta.url);
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, never>;
const now = () => new Date(`${TODAY}T10:00:00Z`);

type Answers = Awaited<ReturnType<typeof allAnswers>>;
type MoneyAnswer = Answers['moneyByDay'];
/** The money answer without the parts that hold no cost, so another change to that screen does not touch this file. */
const moneyFigures = (m: MoneyAnswer) => ({
  total: { fixedCosts: m.total.fixedCosts, oneOffExpenses: m.total.oneOffExpenses, contributionAfterAds: m.total.contributionAfterAds.amount, netProfit: m.total.netProfit },
  buckets: m.buckets.map((b) => [b.from, b.statement.fixedCosts.amount, b.statement.oneOffExpenses.amount, b.statement.netProfit.amount, b.totalCosts]),
  comparison: m.comparison && { range: m.comparison.range, fixedCosts: m.comparison.total.fixedCosts.amount, oneOffExpenses: m.comparison.total.oneOffExpenses.amount, netProfit: m.comparison.total.netProfit.amount, change: m.comparison.changes.netProfit },
  afterCosts: m.moneyFlow,
});
/** The month without the sentence that explains the projection. */
const withoutBasis = (pace: Answers['monthPace']) => ({ ...pace, basis: null });
export const figures = (a: Answers) => ({ ...a, monthPace: withoutBasis(a.monthPace), moneyByDay: moneyFigures(a.moneyByDay), moneyByMonth: moneyFigures(a.moneyByMonth) });

async function current() {
  const answers = await allAnswers(costReaders(new OperatingCostService(costRepository() as never, now, convert, NO_EXPENSES, NO_LOSSES)));
  const withoutRate = costReaders(new OperatingCostService(costRepository({ fixed: [...OLD_FIXED, NO_RATE_FIXED] }) as never, now, convert, NO_EXPENSES, NO_LOSSES));
  const yen = new OperatingCostService(costRepository({ currency: 'JPY', fixed: OLD_FIXED.filter((r) => r.currencyCode === 'EGP').map((r) => ({ ...r, currencyCode: 'JPY', amount: Math.round(r.amount) })), oneOffs: OLD_ONE_OFFS.slice(0, 1).map((r) => ({ ...r, currencyCode: 'JPY', amount: 1501 })) }) as never, now, convert, NO_EXPENSES, NO_LOSSES);
  return plain({
    ...figures(answers),
    withoutRate: { operating: await withoutRate.operating.operating(STORE, { from: '2026-02-20', to: '2026-03-10', days: 1 }), money: moneyFigures(await withoutRate.money({ from: '2026-02-20', to: TODAY, groupBy: 'week' })), monthPace: withoutBasis(await withoutRate.monthPace()), forecast: await withoutRate.forecast() },
    yenLeapYear: await yen.operating(STORE, { from: '2028-02-01', to: '2028-03-01', days: 1 }),
  });
}

describe('totals of the costs that existed before expenses', () => {
  it('are the committed values', async () => {
    const answers = await current();
    if (process.env.WRITE_GOLDEN_COSTS === 'true') writeFileSync(FILE, `${JSON.stringify(answers)}\n`);
    const committed = JSON.parse(readFileSync(FILE, 'utf8'));
    for (const pace of [committed.monthPace, committed.withoutRate.monthPace]) pace.basis = null;
    // Weeks run from Sunday since December 2026 (TZ-04), and these were written with weeks from Monday. The days, the total and the one-off costs of the weeks together are the same.
    const weeks = (from: typeof committed) => {
      const { buckets, ...money } = from.withoutRate.money;
      from.withoutRate.money = money;
      return (buckets as Array<[string, number | null, number]>).reduce((sum, bucket) => sum + bucket[2], 0);
    };
    expect(weeks(answers)).toBe(weeks(committed));
    expect(answers).toEqual(committed);
  });
});
