import { describe, expect, it } from 'vitest';

import { brainCoverage, type BrainSectionValues } from '../../../src/modules/business-knowledge/brain-coverage.js';

const empty: BrainSectionValues = {};
const full: BrainSectionValues = {
  BRAND_VOICE: { voice: 'Friendly', tone: '' },
  GOALS: { targetMarginPercent: 20, targetRoas: 3, monthlyRevenueTarget: 500_000 },
  RULES: { items: [{}] },
  SEASONALITY: { items: [{}] },
  COMPETITORS: { items: [{}] },
  AD_POLICY: { approvedClaims: ['Free returns'] },
  PERSONAS: { items: [{}] },
  PRODUCT_FACTS: { items: [{}] },
};

describe('brain coverage (AHM-291)', () => {
  it('an empty Brain is 0% with every question, ranked by weight', () => {
    const c = brainCoverage(empty, { unitCoverage: 0, unitsUnknownCost: 120 });
    expect(c.score).toBe(0);
    expect(c.questions[0]).toMatchObject({ topic: 'PRODUCT_COSTS', where: 'COSTS' });
    expect(c.questions[0]!.question).toContain('120 units');
    expect(c.questions.map((q) => q.weight)).toEqual([...c.questions.map((q) => q.weight)].sort((a, b) => b - a));
    expect(c.questions.map((q) => q.topic)).toContain('TARGET_MARGIN');
    expect(c.summary).toBe('Brain 0% complete, 11 questions');
  });

  it('answering a question removes it and raises the score', () => {
    const before = brainCoverage(empty, null);
    const after = brainCoverage({ GOALS: { targetMarginPercent: 20 } }, null);
    expect(before.questions.some((q) => q.topic === 'TARGET_MARGIN')).toBe(true);
    expect(after.questions.some((q) => q.topic === 'TARGET_MARGIN')).toBe(false);
    expect(after.score).toBeGreaterThan(before.score);
  });

  it('a complete Brain with known costs is 100% with no questions', () => {
    const c = brainCoverage(full, { unitCoverage: 1, unitsUnknownCost: 0 });
    expect(c).toMatchObject({ score: 100, questions: [], summary: 'Brain 100% complete' });
  });

  it('product costs fill gradually and stop asking at 90% known', () => {
    expect(brainCoverage(full, { unitCoverage: 0.5, unitsUnknownCost: 40 }).score).toBe(95);
    expect(brainCoverage(full, { unitCoverage: 0.95, unitsUnknownCost: 5 }).questions).toEqual([]);
  });

  it('no stock to judge leaves costs out of the score, not counted as zero', () => {
    const c = brainCoverage(full, { unitCoverage: null, unitsUnknownCost: 0 });
    expect(c).toMatchObject({ score: 100, topics: 10, costsNotJudged: true });
  });
});
