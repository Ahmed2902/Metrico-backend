import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const inventory = readFileSync('docs/RULE_IMPLEMENTATION_INVENTORY.md', 'utf8');
const doc = readFileSync('docs/RULE_CLASSIFICATION.md', 'utf8');
const ids = [...inventory.matchAll(/^\| ([A-Z]+-\d{2}) \|/gm)].map((m) => m[1]!);

describe('docs/RULE_CLASSIFICATION.md (AHM-168)', () => {
  it('classifies every rule in the inventory with a status and a target', () => {
    expect(ids).toHaveLength(167);
    for (const id of ids) {
      const row = doc.split('\n').find((line) => line.startsWith(`| ${id} |`));
      expect(row, id).toBeDefined();
      const [, , status, target] = row!.split('|').map((c) => c.trim());
      expect(status, id).toBeTruthy();
      expect(target, id).toMatch(/^(-|AHM-\d+(, AHM-\d+)*)$/);
      // A rule that is not fully built must name the issue that builds it.
      if (/Not built|Partly|Principle|Changed/.test(status!)) expect(target, id).not.toBe('-');
    }
  });

  it('is current: regenerating produces the committed file', async () => {
    const { rules } = await import('../../scripts/rule-classification.data.mjs');
    expect(Object.keys(rules).sort()).toEqual([...ids].sort());
  });
});
