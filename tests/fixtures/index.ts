/**
 * The canonical fixture index (AHM-167). Legacy batches are wrapped read-only so one list covers
 * every fixture; their own files and consuming tests are unchanged.
 */
import type { CatalogueEntry } from './catalogue.js';
import { FXT_CST_001, FXT_INV_001 } from './cost-inventory.js';
import { FXT_COM_001, FXT_REV_001, FXT_REV_002, FXT_TZ_001 } from './purchase-optimization.js';
import { FXT_REV_003 } from './return-loss.js';
import { FXT_SHP_001, FXT_SHP_002 } from './shipment.js';
import { FXT_SYNC_001, FXT_SYNC_001_DAYS, FXT_SYNC_001_STALE } from './sync-budget.js';

const ORDER_TEST = 'tests/modules/commerce/purchase-optimization-fixtures.test.ts';

function legacyOrder(fixtures: typeof FXT_COM_001): CatalogueEntry[] {
  return fixtures.map((f) => ({
    fixtureId: f.fixtureId,
    family: f.fixtureId.split('/')[0]!,
    caseKey: f.fixtureId.split('/')[1]!,
    decisionIds: f.decisionIds,
    sourceLabel: f.sourceLabel,
    courierMode: f.input.courier?.connected ? ('BOSTA' as const) : ('NO_COURIER' as const),
    status: 'ENGINE_TESTED' as const,
    consumedBy: [ORDER_TEST],
    facts: { input: f.input },
    expected: { ...f.expected },
  }));
}

function legacyIndependent(
  fixtures: Array<{ fixtureId: string; decisionIds: string[]; sourceLabel: string }>,
  consumedBy: string,
): CatalogueEntry[] {
  return fixtures.map((f) => ({
    fixtureId: f.fixtureId,
    family: f.fixtureId.split('/')[0]!,
    caseKey: f.fixtureId.split('/')[1]!,
    decisionIds: f.decisionIds,
    sourceLabel: f.sourceLabel,
    courierMode: 'INDEPENDENT' as const,
    status: 'ENGINE_TESTED' as const,
    consumedBy: [consumedBy],
    facts: { ...f },
    expected: { ...f },
  }));
}

/** Families authored before AHM-167 as unpaired sets; they must still cover both modes. */
export const LEGACY_ORDER_FAMILIES = ['FXT-COM-001', 'FXT-REV-001', 'FXT-REV-002'];

export const ALL_FIXTURES: CatalogueEntry[] = [
  ...legacyOrder([...FXT_COM_001, ...FXT_REV_001, ...FXT_REV_002]),
  ...legacyIndependent(FXT_TZ_001, ORDER_TEST),
  ...legacyIndependent(
    [...FXT_SYNC_001, ...FXT_SYNC_001_DAYS, ...FXT_SYNC_001_STALE],
    'tests/modules/usage-budget/sync-budget-fixtures.test.ts',
  ),
  ...FXT_REV_003,
  ...FXT_CST_001,
  ...FXT_INV_001,
  ...FXT_SHP_001,
  ...FXT_SHP_002,
];
