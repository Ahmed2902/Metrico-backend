import { describe, expect, it } from 'vitest';

import { deriveOrderFacts } from '../../../src/modules/commerce/order-facts.js';
import { dailySyncInstant } from '../../../src/modules/intelligence/intelligence.dates.js';
import { FXT_COM_001, FXT_REV_001, FXT_REV_002, FXT_TZ_001 } from '../../fixtures/purchase-optimization.js';

const orderFixtures = [...FXT_COM_001, ...FXT_REV_001, ...FXT_REV_002];
const allFixtures = [...orderFixtures, ...FXT_TZ_001];

describe('purchase-optimization fixture catalogue', () => {
  it('has unique ids and exact rule ids (no ranges)', () => {
    const ids = allFixtures.map((f) => f.fixtureId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of allFixtures) {
      expect(f.decisionIds.length).toBeGreaterThan(0);
      for (const id of f.decisionIds) expect(id).toMatch(/^[A-Z]+-\d{2}$/);
      expect(f.sourceLabel).toMatch(/^synthetic /);
    }
  });

  describe.each(orderFixtures)('$fixtureId ($decisionIds)', (fixture) => {
    it('matches expected order facts', () => {
      const facts = deriveOrderFacts(fixture.input);
      expect(facts.demandEligible).toBe(fixture.expected.demandEligible);
      expect(facts.revenueState).toBe(fixture.expected.revenueState);
      for (const reason of fixture.expected.reasons ?? []) expect(facts.reasons).toContain(reason);
    });
  });

  describe.each(FXT_TZ_001)('$fixtureId ($decisionIds)', (fixture) => {
    it('matches the expected daily sync instant', () => {
      const r = dailySyncInstant(fixture.localDate, fixture.timeZone);
      expect(r.instant.toISOString()).toBe(fixture.expectedSyncInstant);
      expect(r.resolution).toBe(fixture.expectedResolution);
    });
  });
});
