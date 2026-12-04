import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  deriveOrderFacts,
  type OrderFactsInput,
} from '../../../src/modules/commerce/order-facts.js';
import { isCourierSensitive } from '../../fixtures/catalogue.js';
import { allRuleIds, renderCatalogueDoc } from '../../fixtures/catalogue-doc.js';
import { ALL_FIXTURES, LEGACY_ORDER_FAMILIES } from '../../fixtures/index.js';

const PII = [
  /@[a-z0-9-]+\.[a-z]{2,}/i, // email
  /\+?\d[\d\s-]{9,}\d/, // phone-like digit run
  /\b(street|st\.|road|apartment|flat)\b/i,
];

describe('fixture catalogue invariants', () => {
  it('has unique ids and exact, known rule ids', () => {
    const ids = ALL_FIXTURES.map((f) => f.fixtureId);
    expect(new Set(ids).size).toBe(ids.length);
    const known = new Set(allRuleIds());
    for (const f of ALL_FIXTURES) {
      expect(f.decisionIds.length, f.fixtureId).toBeGreaterThan(0);
      for (const id of f.decisionIds)
        expect(known.has(id), `${f.fixtureId} cites unknown rule ${id}`).toBe(true);
    }
  });

  it('is synthetic and contains no personal data', () => {
    for (const f of ALL_FIXTURES) {
      expect(f.sourceLabel, f.fixtureId).toMatch(/^synthetic /);
      const text = JSON.stringify({ facts: f.facts, expected: f.expected, label: f.sourceLabel });
      for (const pattern of PII) expect(text, f.fixtureId).not.toMatch(pattern);
    }
  });

  it('has expected facts and an existing consuming test for every fixture', () => {
    for (const f of ALL_FIXTURES) {
      expect(Object.keys(f.expected).length, f.fixtureId).toBeGreaterThan(0);
      expect(f.consumedBy.length, f.fixtureId).toBeGreaterThan(0);
      for (const file of f.consumedBy)
        expect(existsSync(file), `${f.fixtureId} -> ${file}`).toBe(true);
      if (f.status === 'CONTRACT_ONLY') expect(f.engineIssue, f.fixtureId).toMatch(/^AHM-\d+$/);
    }
  });

  it('ships courier-sensitive fixtures in both modes', () => {
    const sensitive = ALL_FIXTURES.filter((f) => isCourierSensitive(f.decisionIds));
    const keys = new Set(sensitive.map((f) => `${f.family}/${f.caseKey}`));
    for (const key of keys) {
      const family = key.split('/')[0]!;
      if (LEGACY_ORDER_FAMILIES.includes(family)) continue;
      const modes = sensitive
        .filter((f) => `${f.family}/${f.caseKey}` === key)
        .map((f) => f.courierMode)
        .sort();
      expect(modes, key).toEqual(['BOSTA', 'NO_COURIER']);
    }
    for (const family of LEGACY_ORDER_FAMILIES) {
      const modes = new Set(
        ALL_FIXTURES.filter((f) => f.family === family).map((f) => f.courierMode),
      );
      expect(modes.has('BOSTA') && modes.has('NO_COURIER'), family).toBe(true);
    }
    for (const f of sensitive) expect(f.courierMode, f.fixtureId).not.toBe('INDEPENDENT');
  });

  it('keeps docs/FIXTURE_CATALOGUE.md in sync with the fixtures', () => {
    expect(readFileSync('docs/FIXTURE_CATALOGUE.md', 'utf8')).toBe(renderCatalogueDoc());
  });
});

describe('engine-tested fixtures', () => {
  const engine = ALL_FIXTURES.filter((f) => f.facts.engineInput);
  it('covers the shipment cases that order facts already decide', () => {
    expect(engine.length).toBeGreaterThan(10);
  });
  it.each(engine.map((f) => [f.fixtureId, f] as const))('%s', (_id, f) => {
    const input = f.facts.engineInput as OrderFactsInput;
    const expected = f.expected.engineExpected as {
      revenueState: string;
      demandEligible: boolean;
      reasons?: string[];
    };
    const facts = deriveOrderFacts(input);
    expect(facts.revenueState).toBe(expected.revenueState);
    expect(facts.demandEligible).toBe(expected.demandEligible);
    for (const reason of expected.reasons ?? []) expect(facts.reasons).toContain(reason);
  });
});

type Loss = {
  status: string;
  total?: number | null;
  knownSubtotal?: number;
  unknownComponents?: string[];
  components?: Record<string, number>;
  recognisedTotal?: number;
  pendingTotal?: number;
  totalsByCurrency?: Record<string, number>;
};

describe('return-loss expected facts (REV-19, REV-20, REV-21)', () => {
  const rev3 = ALL_FIXTURES.filter((f) => f.family === 'FXT-REV-003');

  it.each(rev3.map((f) => [f.fixtureId, f] as const))('%s is internally consistent', (_id, f) => {
    const loss = f.expected.returnLoss as Loss;
    const sum = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);
    if (loss.status === 'KNOWN' && loss.total != null && loss.components) {
      expect(sum(loss.components)).toBe(loss.total);
    }
    if (loss.status === 'INCOMPLETE' || loss.status === 'UNKNOWN') {
      // Unknown is never zero, and never a partial sum presented as the total.
      expect(loss.total).toBeNull();
    }
    if (loss.status === 'INCOMPLETE') {
      expect(loss.unknownComponents!.length).toBeGreaterThan(0);
      expect(loss.knownSubtotal).toBe(sum(loss.components ?? {}));
    }
    if (loss.status === 'PENDING_CONFIRMATION') {
      expect(loss.recognisedTotal).toBe(0);
      expect(loss.pendingTotal).toBeGreaterThan(0);
    }
    // Product cost is counted once: a loss component never repeats the lost unit's COGS (REV-19).
    if (f.expected.productCostTreatment === 'CANONICAL_COGS') {
      expect(f.expected.productCostInReturnLoss).toBe(0);
      expect(f.expected.productCostCountedTimes).toBe(1);
    }
    if (f.expected.productCostTreatment === 'NOT_A_LOSS') {
      expect(f.expected.productCostInReturnLoss).toBe(0);
    }
  });

  it('keeps both courier modes aligned on the money outcome', () => {
    const byCase = new Map<string, Loss[]>();
    for (const f of rev3)
      byCase.set(f.caseKey, [...(byCase.get(f.caseKey) ?? []), f.expected.returnLoss as Loss]);
    for (const [key, [a, b]] of byCase) expect(a, key).toEqual(b);
  });
});

describe('cost, COGS and inventory expected facts (REV-14, REV-15, INV-*)', () => {
  it('never zero-fills a missing cost', () => {
    for (const f of ALL_FIXTURES.filter((x) => ['FXT-CST-001', 'FXT-INV-001'].includes(x.family))) {
      const block = (f.expected.cogs ?? f.expected.valuation) as
        | {
            status: string;
            total: number | null;
            knownSubtotal: number;
            coverage: { known: number; total: number };
          }
        | undefined;
      if (!block) continue;
      if (block.coverage.known < block.coverage.total) {
        expect(block.status, f.fixtureId).toBe('INCOMPLETE');
        expect(block.total, f.fixtureId).toBeNull();
      } else {
        expect(block.total, f.fixtureId).toBe(block.knownSubtotal);
      }
    }
  });

  it('keeps Unknown online stock out of the numbers', () => {
    const f = ALL_FIXTURES.find((x) => x.caseKey === 'no-online-location-is-unknown-not-zero')!;
    expect(f.expected.onlineStock).toBeNull();
    expect(f.expected.physicalStock).toBe(9);
  });

  it('reverses COGS only on confirmed restock or cancellation', () => {
    const notRestocked = ALL_FIXTURES.filter(
      (f) => f.caseKey === 'return-confirmed-not-restocked-keeps-cogs',
    );
    for (const f of notRestocked) expect(f.expected.cogsReversed, f.fixtureId).toBe(0);
    const restocked = ALL_FIXTURES.filter(
      (f) => f.caseKey === 'return-confirmed-and-restocked-reverses-cogs',
    );
    for (const f of restocked) expect(f.expected.cogsReversed, f.fixtureId).toBe(300);
  });

  it('derives valuation arithmetic', () => {
    const f = ALL_FIXTURES.find(
      (x) => x.caseKey === 'valuation-separates-on-hand-sellable-and-damaged',
    )!;
    const v = f.facts.variant as { onHand: number; damaged: number; unitCost: number };
    expect(f.expected.onHandValue).toBe(v.onHand * v.unitCost);
    expect(f.expected.sellableValue).toBe((v.onHand - v.damaged) * v.unitCost);
    expect(f.expected.damagedValue).toBe(v.damaged * v.unitCost);
  });
});
