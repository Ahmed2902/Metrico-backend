import { describe, expect, it } from 'vitest';

import { adEfficiencyPart, cashPart, dataCoveragePart, deliveryPart, healthScore, marginPart } from '../../../src/modules/business-performance/health-score.js';
import type { Line, Statement } from '../../../src/modules/business-performance/money-statement.js';

const line = (amount: number | null, over: Partial<Line> = {}): Line => ({ amount, knownAmount: amount ?? 0, state: amount === null ? 'UNKNOWN' : 'KNOWN', coverage: null, sources: [], notes: [], ...over });
const statement = (over: { revenue?: number | null; profit?: number | null; spend?: number | null; before?: number | null; cogsCoverage?: { known: number; total: number } | null } = {}) =>
  ({
    orders: 10,
    revenue: { netRevenue: line(over.revenue === undefined ? 1000 : over.revenue) },
    costs: { cogs: line(0, { coverage: over.cogsCoverage === undefined ? { known: 10, total: 10 } : over.cogsCoverage }) },
    adSpend: line(over.spend === undefined ? 200 : over.spend),
    contributionBeforeAds: line(over.before === undefined ? 500 : over.before),
    netProfit: line(over.profit === undefined ? 200 : over.profit),
  }) as unknown as Statement;

describe('health score (AHM-297)', () => {
  it('scores margin against the target, with a default of 20%', () => {
    expect(marginPart(statement(), null).score).toBe(100);
    expect(marginPart(statement({ profit: 100 }), null).score).toBe(50);
    expect(marginPart(statement({ profit: 100 }), 10).score).toBe(100);
    expect(marginPart(statement({ profit: -50 }), null).score).toBe(0);
  });

  it('scores ad efficiency against break-even and leaves it out with no spend or an Unknown input', () => {
    // ROAS 5x, break-even 2x: well above 1.5x of break-even.
    expect(adEfficiencyPart(statement()).score).toBe(100);
    // ROAS exactly at break-even (revenue 1000, spend 500, contribution 500 -> break-even 2x, ROAS 2x): 50.
    expect(adEfficiencyPart(statement({ spend: 500 })).score).toBe(50);
    expect(adEfficiencyPart(statement({ spend: 0 })).score).toBeNull();
    expect(adEfficiencyPart(statement({ before: null })).leftOut).toMatch(/Unknown/);
  });

  it('leaves out, rather than scoring 0, a part with Unknown inputs', () => {
    expect(marginPart(statement({ profit: null }), null).score).toBeNull();
    expect(dataCoveragePart(statement({ cogsCoverage: { known: 0, total: 0 } })).score).toBeNull();
    expect(deliveryPart(null).leftOut).toMatch(/Connect a courier/);
    expect(cashPart({ courierConnected: true, collected: 100, onTheRoad: null }).score).toBeNull();
  });

  it('says it is based on 3 of 5 parts and changing one input moves only its part', () => {
    const parts = (profit: number) => [marginPart(statement({ profit }), null), adEfficiencyPart(statement()), deliveryPart(null), cashPart({ courierConnected: false, collected: null, onTheRoad: null }), dataCoveragePart(statement())];
    const a = healthScore(parts(200));
    const b = healthScore(parts(100));
    expect(a.basedOn).toMatchObject({ parts: 3, of: 5, label: 'Based on 3 of 5 parts' });
    expect(a.parts.find((p) => p.key === 'adEfficiency')).toEqual(b.parts.find((p) => p.key === 'adEfficiency'));
    expect(b.parts.find((p) => p.key === 'margin')!.score).toBe(50);
    expect(a.score).toBeGreaterThan(b.score as number);
    expect(b.weakestPart).toBe('margin');
  });

  it('gives no score with fewer than two parts', () => {
    expect(healthScore([marginPart(statement(), null), adEfficiencyPart(statement({ spend: 0 })), deliveryPart(null)]).score).toBeNull();
  });

  it('scores delivery and cash when a courier is connected', () => {
    expect(deliveryPart({ connected: true, delivered: 90, returned: 10 }).score).toBe(100);
    expect(deliveryPart({ connected: true, delivered: 5, returned: 2 }).leftOut).toMatch(/Fewer than 10/);
    expect(cashPart({ courierConnected: true, collected: 300, onTheRoad: 100 }).score).toBe(75);
  });
});
