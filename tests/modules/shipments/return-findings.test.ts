import { describe, expect, it } from 'vitest';

import { returnFindingDrafts } from '../../../src/modules/shipments/return-findings.js';
import { createReturnFindingSource } from '../../../src/modules/shipments/return-findings.source.js';
import { returnsBreakdown, type ReturnShipment } from '../../../src/modules/shipments/return-reasons.js';

const windows = { window: { from: '2026-11-24', to: '2026-12-23' }, previousWindow: { from: '2026-10-25', to: '2026-11-23' } };
const parcels = (count: number, returned: number, over: Partial<ReturnShipment> = {}, wrongAddress = 0): ReturnShipment[] =>
  Array.from({ length: count }, (_, i) => ({ date: '2026-12-10', status: i < returned ? 'RETURNED' : 'DELIVERED', city: 'Cairo', district: null, reasonText: i < wrongAddress ? 'Wrong address' : 'not answering', sendFee: 40, returnFee: 20, ...over }));
const rules = (current: ReturnShipment[], previous: ReturnShipment[] = []) => returnFindingDrafts({ ...windows, returns: returnsBreakdown(current, previous) }).map((d) => d.ruleId);

describe('return findings (AHM-311)', () => {
  it('raises a rising wrong-address share only with enough returns in both periods', () => {
    expect(rules(parcels(200, 25, {}, 8), parcels(200, 25, {}, 2))).toEqual(['delivery_wrong_address_rising']);
    expect(rules(parcels(200, 25, {}, 8), parcels(200, 25, {}, 7))).toEqual([]); // steady
    expect(rules(parcels(200, 25, {}, 3), parcels(200, 25, {}, 1))).toEqual([]); // small share
    expect(rules(parcels(200, 25, {}, 8), parcels(50, 5, {}, 0))).toEqual([]); // too few before
    expect(rules(parcels(200, 25, {}, 8))).toEqual([]); // nothing to compare
  });

  it('names the district that stands out, and the city when no district is known', () => {
    const quiet = parcels(200, 10);
    const [draft] = returnFindingDrafts({ ...windows, returns: returnsBreakdown([...quiet, ...parcels(40, 16, { city: 'Assiut', district: 'Downtown' })], []) });
    expect(draft).toMatchObject({ ruleId: 'delivery_area_returns_high', severity: 'HIGH', evidence: { area: 'Assiut, Downtown', finishedParcels: 40, returnedParcels: 16, areaReturnRatePercent: 40 } });
    const [byCity] = returnFindingDrafts({ ...windows, returns: returnsBreakdown([...quiet, ...parcels(40, 16, { city: 'Assiut' })], []) });
    expect(byCity!.evidence).toMatchObject({ area: 'Assiut' });
    expect(rules([...quiet, ...parcels(12, 6, { city: 'Assiut' })])).toEqual([]); // too few parcels
    expect(rules(parcels(200, 60))).toEqual([]); // the whole store is high, no area stands out
  });

  it('raises nothing without a courier or when the read was cut short', async () => {
    const read = { courierConnected: true, ...windows, mayBeIncomplete: true, ...returnsBreakdown(parcels(200, 25, {}, 8), parcels(200, 25, {}, 2)) };
    const run = (value: unknown) => createReturnFindingSource({ read: async () => value as never })('s1', new Date());
    expect(await run({ courierConnected: false })).toEqual([]);
    expect(await run(read)).toEqual([]);
    expect(await run({ ...read, mayBeIncomplete: false })).toHaveLength(1);
  });
});
