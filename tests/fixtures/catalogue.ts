/**
 * Shared shape of the canonical fixture catalogue (AHM-167, AHM-113, AHM-74).
 *
 * Every fixture has a stable id, exact rule ids, a no-PII label, expected facts and a consuming
 * test. Fixtures that touch delivery, returns, revenue or shipping come as a pair: one case in
 * `NO_COURIER` mode and the same case in `BOSTA` mode, sharing a `caseKey`.
 *
 * `status` says how far the consuming test goes:
 * - `ENGINE_TESTED`: the production engine named in `engine` computes the `engineExpected` facts.
 * - `CONTRACT_ONLY`: the engine is not built yet. The catalogue test still checks the expected
 *   facts for internal consistency (Unknown is never zero, components add up). The issue in
 *   `engineIssue` must add the real engine assertion when it lands.
 */
export type CourierMode = 'NO_COURIER' | 'BOSTA' | 'INDEPENDENT';

export interface CatalogueEntry {
  fixtureId: string;
  family: string;
  caseKey: string;
  decisionIds: string[];
  sourceLabel: string;
  courierMode: CourierMode;
  status: 'ENGINE_TESTED' | 'CONTRACT_ONLY';
  /** Linear issue that owns the missing engine assertion (CONTRACT_ONLY only). */
  engineIssue?: string;
  /** Test files that consume this fixture, relative to the repository root. */
  consumedBy: string[];
  facts: Record<string, unknown>;
  expected: Record<string, unknown>;
}

/** Rule families whose fixtures must exist in both courier modes. */
export const COURIER_SENSITIVE_PREFIXES = ['REV', 'SHP'];
export const COURIER_SENSITIVE_RULES = ['INV-07', 'COM-10'];
/** REV rules whose outcome does not depend on whether a courier is connected. */
export const COURIER_INDEPENDENT_RULES = ['REV-15'];

export function isCourierSensitive(decisionIds: string[]): boolean {
  return decisionIds.some(
    (id) =>
      COURIER_SENSITIVE_RULES.includes(id) ||
      (!COURIER_INDEPENDENT_RULES.includes(id) &&
        COURIER_SENSITIVE_PREFIXES.some((prefix) => id.startsWith(`${prefix}-`))),
  );
}

export interface ModeCase {
  caseKey: string;
  decisionIds: string[];
  label: string;
  facts: Record<string, unknown>;
  expected: Record<string, unknown>;
  /** Replace facts/expected for one mode when the courier changes the evidence. */
  byMode?: Partial<
    Record<
      'NO_COURIER' | 'BOSTA',
      { facts?: Record<string, unknown>; expected?: Record<string, unknown> }
    >
  >;
  status?: CatalogueEntry['status'];
  engineIssue?: string;
}

/** Expand each case into its NO_COURIER and BOSTA fixtures. */
export function inBothModes(
  family: string,
  consumedBy: string[],
  cases: ModeCase[],
  defaults: { status: CatalogueEntry['status']; engineIssue?: string },
): CatalogueEntry[] {
  return cases.flatMap((c) =>
    (['NO_COURIER', 'BOSTA'] as const).map((mode) => {
      const override = c.byMode?.[mode];
      const noun = mode === 'BOSTA' ? 'Bosta connected' : 'no courier connected';
      return {
        fixtureId: `${family}/${c.caseKey}/${mode === 'BOSTA' ? 'bosta' : 'no-courier'}`,
        family,
        caseKey: c.caseKey,
        decisionIds: c.decisionIds,
        sourceLabel: `synthetic ${c.label}, ${noun}`,
        courierMode: mode,
        status: c.status ?? defaults.status,
        engineIssue: c.engineIssue ?? defaults.engineIssue,
        consumedBy,
        facts: { courierMode: mode, ...c.facts, ...override?.facts },
        expected: { ...c.expected, ...override?.expected },
      };
    }),
  );
}
