import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { mapBostaState } from '../../../src/modules/bosta/bosta.status.js';

/**
 * The mapping table in docs/COURIER_DATA_CONTRACT.md is the source of truth for reviewers. This test reads it and
 * checks the code gives the same answer for every row and every webhook type the row applies to, so the document
 * and the code cannot drift apart (AHM-209).
 */
const doc = readFileSync(new URL('../../../docs/COURIER_DATA_CONTRACT.md', import.meta.url), 'utf8');
const section = doc.slice(doc.indexOf('## Status mapping'), doc.indexOf('## Not in this change'));
const rows = section
  .split('\n')
  .map((line) => line.split('|').map((cell) => cell.trim()))
  .filter((cells) => /^\d+$/.test(cells[1] ?? ''))
  .map((cells) => ({ code: Number(cells[1]), name: cells[2]!, appliesTo: cells[3]!, status: cells[4]!.replace(/`/g, '').split(/\s/)[0]! }));

const WEBHOOK_TYPES: Record<string, string> = { Send: 'SEND', 'Fulfillment Send': 'FXF_SEND', Exchange: 'EXCHANGE', CRP: 'CUSTOMER_RETURN_PICKUP', RTO: 'RTO' };
function typesFor(appliesTo: string): string[] {
  if (/^all/i.test(appliesTo)) return Object.values(WEBHOOK_TYPES);
  return appliesTo
    .split(',')
    .map((t) => WEBHOOK_TYPES[t.trim()])
    .filter((t): t is string => Boolean(t));
}

describe('status mapping table', () => {
  it('has the rows the document promises', () => {
    expect(rows.length).toBeGreaterThanOrEqual(24);
  });

  for (const row of rows) {
    for (const type of typesFor(row.appliesTo)) {
      it(`${row.code} ${row.name} (${type}) -> ${row.status}`, () => {
        const result = mapBostaState(type, row.code);
        if (row.status === 'UNKNOWN') {
          // "UNKNOWN" in the table means no status of its own: either unmapped (UNKNOWN) or the archive marker (keep).
          expect(result.status === 'UNKNOWN' || result.status === null).toBe(true);
        } else {
          expect(result.status).toBe(row.status);
        }
      });
    }
  }

  it('never maps a delivery state for a return type or the reverse', () => {
    expect(mapBostaState('RTO', 45).status).toBe('UNKNOWN');
    expect(mapBostaState('SEND', 46).status).toBe('UNKNOWN');
  });
});
