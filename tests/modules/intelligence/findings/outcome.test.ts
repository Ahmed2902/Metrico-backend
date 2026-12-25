import { describe, expect, it } from 'vitest';

import { judgeOutcome, outcomeWindows, type OutcomeSnapshot, type OutcomeTarget } from '../../../../src/modules/intelligence/findings/outcome.js';

const campaign: OutcomeTarget = { type: 'CAMPAIGN', id: 'c1', name: 'Summer sale' };
const variant: OutcomeTarget = { type: 'VARIANT', id: 'v1', name: 'Blue shirt (M)' };
const snap = (values: OutcomeSnapshot['values'], over: Partial<OutcomeSnapshot> = {}): OutcomeSnapshot => ({ window: { from: '2026-12-01', to: '2026-12-07' }, currency: 'EGP', values, caveats: [], ...over });

describe('outcomeWindows', () => {
  it('compares the same number of days before and after, leaving the Done day out of both', () => {
    expect(outcomeWindows('2026-12-10', 7)).toEqual({ days: 7, before: { from: '2026-12-03', to: '2026-12-09' }, after: { from: '2026-12-11', to: '2026-12-17' }, reviewOn: '2026-12-18' });
  });
  it('uses a week when the decision has no review time, and never less than a week or more than four', () => {
    expect(outcomeWindows('2026-12-10', null).days).toBe(7);
    expect(outcomeWindows('2026-12-10', 3).days).toBe(7);
    expect(outcomeWindows('2026-12-10', 90).days).toBe(28);
  });
});

describe('judgeOutcome: CUT', () => {
  const before = snap({ spend: 1000, blendedSpend: 4000, blendedRoas: 2.0, blendedContribution: 300 });
  it('worked when spend fell and profit after ads held or rose', () => {
    const after = snap({ spend: 500, blendedSpend: 3500, blendedRoas: 2.2, blendedContribution: 620 });
    const verdict = judgeOutcome('CUT', campaign, before, after);
    expect(verdict.verdict).toBe('WORKED');
    expect(verdict.summary).toContain('−50%');
    expect(verdict.summary).toContain('300 EGP to 620 EGP');
  });
  it('did not work when profit fell by more than noise', () => {
    const verdict = judgeOutcome('CUT', campaign, before, snap({ spend: 500, blendedSpend: 3500, blendedRoas: 1.8, blendedContribution: 20 }));
    expect(verdict.verdict).toBe('DID_NOT_WORK');
    expect(verdict.summary).toContain('Profit fell by 280 EGP');
  });
  it('treats a small dip inside the noise as unchanged', () => {
    expect(judgeOutcome('CUT', campaign, before, snap({ spend: 500, blendedSpend: 3500, blendedRoas: 2.0, blendedContribution: 250 })).verdict).toBe('WORKED');
  });
  it('is inconclusive when the cut does not appear to have been made', () => {
    const verdict = judgeOutcome('CUT', campaign, before, snap({ spend: 950, blendedSpend: 4000, blendedRoas: 2, blendedContribution: 300 }));
    expect(verdict.verdict).toBe('INCONCLUSIVE');
    expect(verdict.summary).toContain('does not look like it was made');
  });
  it('is inconclusive when profit is unknown, never zero', () => {
    const verdict = judgeOutcome('CUT', campaign, before, snap({ spend: 500, blendedSpend: 3500, blendedRoas: null, blendedContribution: null }));
    expect(verdict.verdict).toBe('INCONCLUSIVE');
    expect(verdict.summary).toContain('costs are missing');
  });
  it('is inconclusive when spend was unknown before', () => {
    expect(judgeOutcome('CUT', campaign, snap({ spend: null }), snap({ spend: 500 })).verdict).toBe('INCONCLUSIVE');
  });
  it('is inconclusive when the return slipped while profit held', () => {
    expect(judgeOutcome('CUT', campaign, before, snap({ spend: 500, blendedSpend: 3500, blendedRoas: 1.7, blendedContribution: 310 })).verdict).toBe('INCONCLUSIVE');
  });
});

describe('a change in how VAT is counted between the two periods', () => {
  const values = { spend: 1000, blendedSpend: 4000, blendedRoas: 2.0, blendedContribution: 300 };
  const cut = { spend: 500, blendedSpend: 3500, blendedRoas: 1.7, blendedContribution: 20 };
  it('gives no verdict, in both directions, and one again when both sides count the same', () => {
    const without = { salesWithoutTax: true as const };
    for (const [a, b] of [[{}, without], [without, {}]]) expect(judgeOutcome('CUT', campaign, snap(values, a), snap(cut, b))).toMatchObject({ verdict: 'INCONCLUSIVE', note: 'TAX_RULE_CHANGED' });
    expect(judgeOutcome('CUT', campaign, snap(values, without), snap(cut, without)).verdict).toBe('DID_NOT_WORK');
  });
  it('does not matter for a restock, which is judged on units', () => {
    const units = { unitsSold: 10, daysObserved: 7, stockOutDays: 0 };
    expect(judgeOutcome('RESTOCK', variant, snap(units), snap(units, { salesWithoutTax: true }))).toEqual(judgeOutcome('RESTOCK', variant, snap(units), snap(units)));
  });
});

describe('judgeOutcome: SCALE', () => {
  const before = snap({ spend: 400, creditedRoas: 4, contribution: 500 });
  it('worked when spend rose, the return held within 15% and profit rose', () => {
    const verdict = judgeOutcome('SCALE', campaign, before, snap({ spend: 480, creditedRoas: 3.5, contribution: 640 }));
    expect(verdict.verdict).toBe('WORKED');
    expect(verdict.summary).toContain('rose by 140 EGP');
  });
  it('did not work when the return fell by more than 15%', () => {
    const verdict = judgeOutcome('SCALE', campaign, before, snap({ spend: 480, creditedRoas: 3.2, contribution: 520 }));
    expect(verdict.verdict).toBe('DID_NOT_WORK');
    expect(verdict.summary).toContain('15%');
  });
  it('did not work when the return held but profit did not rise', () => {
    expect(judgeOutcome('SCALE', campaign, before, snap({ spend: 480, creditedRoas: 3.6, contribution: 480 })).verdict).toBe('DID_NOT_WORK');
  });
  it('is inconclusive when spend did not rise', () => {
    expect(judgeOutcome('SCALE', campaign, before, snap({ spend: 405, creditedRoas: 4, contribution: 500 })).verdict).toBe('INCONCLUSIVE');
  });
  it('is inconclusive when the credited return is unknown', () => {
    expect(judgeOutcome('SCALE', campaign, before, snap({ spend: 480, creditedRoas: null, contribution: null })).verdict).toBe('INCONCLUSIVE');
  });
  it('still says the return fell when profit is unknown', () => {
    expect(judgeOutcome('SCALE', campaign, snap({ spend: 400, creditedRoas: 4, contribution: null }), snap({ spend: 480, creditedRoas: 2, contribution: null })).verdict).toBe('DID_NOT_WORK');
  });
  it('is inconclusive when the return held but profit is unknown', () => {
    expect(judgeOutcome('SCALE', campaign, snap({ spend: 400, creditedRoas: 4, contribution: null }), snap({ spend: 480, creditedRoas: 4, contribution: null })).verdict).toBe('INCONCLUSIVE');
  });
});

describe('judgeOutcome: RESTOCK', () => {
  const win = { window: { from: '2026-12-11', to: '2026-12-17' } };
  const before = snap({ unitsSold: 30 });
  it('worked when it stayed in stock and kept selling', () => {
    const verdict = judgeOutcome('RESTOCK', variant, before, snap({ unitsSold: 31, daysObserved: 7, stockOutDays: 0 }, win));
    expect(verdict.verdict).toBe('WORKED');
    expect(verdict.summary).toContain('sold 30 units in the 7 days before and 31 in the 7 days after');
  });
  it('did not work when it ran out of stock', () => {
    const verdict = judgeOutcome('RESTOCK', variant, before, snap({ unitsSold: 12, daysObserved: 7, stockOutDays: 3 }, win));
    expect(verdict.verdict).toBe('DID_NOT_WORK');
    expect(verdict.summary).toContain('out of stock on 3 of 7 days');
  });
  it('is inconclusive when stock was captured on too few days', () => {
    expect(judgeOutcome('RESTOCK', variant, before, snap({ unitsSold: 30, daysObserved: 2, stockOutDays: 0 }, win)).verdict).toBe('INCONCLUSIVE');
  });
  it('is inconclusive when sales fell although stock was there', () => {
    const verdict = judgeOutcome('RESTOCK', variant, before, snap({ unitsSold: 10, daysObserved: 7, stockOutDays: 0 }, win));
    expect(verdict.verdict).toBe('INCONCLUSIVE');
    expect(verdict.summary).toContain('demand');
  });
  it('is inconclusive when nothing sold either side', () => {
    expect(judgeOutcome('RESTOCK', variant, snap({ unitsSold: 0 }), snap({ unitsSold: 0, daysObserved: 7, stockOutDays: 0 }, win)).verdict).toBe('INCONCLUSIVE');
  });
  it('is inconclusive when stock days are unknown', () => {
    expect(judgeOutcome('RESTOCK', variant, before, snap({ unitsSold: 30, daysObserved: 7, stockOutDays: null }, win)).verdict).toBe('INCONCLUSIVE');
  });
});

describe('judgeOutcome: another big change in the window', () => {
  it('is inconclusive for every action, and says why', () => {
    const after = snap({ spend: 500, blendedContribution: 900, blendedRoas: 3, blendedSpend: 100, creditedRoas: 4, contribution: 900, unitsSold: 40, daysObserved: 7, stockOutDays: 0 }, { caveats: ['the campaign was edited again on 2026-12-12.'] });
    for (const action of ['CUT', 'SCALE', 'RESTOCK'] as const) {
      const verdict = judgeOutcome(action, campaign, snap({ spend: 1000, creditedRoas: 4, contribution: 100, blendedContribution: 1, blendedRoas: 1, unitsSold: 1 }), after);
      expect(verdict.verdict).toBe('INCONCLUSIVE');
      expect(verdict.summary).toContain('edited again on 2026-12-12');
    }
  });
});
