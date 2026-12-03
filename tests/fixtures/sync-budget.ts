/**
 * FXT-SYNC-001: provider-read budget and staleness cases (AHM-113, AHM-74).
 * Synthetic data only. Byte counts are written as MB for readability. Rule IDs are exact.
 */
const MB = 1024 * 1024;

export interface BudgetFixture {
  fixtureId: string;
  decisionIds: string[];
  sourceLabel: string;
  purpose: 'SCHEDULED_SYNC' | 'WEBHOOK_RECONCILIATION';
  storeMb: number;
  integrationMb: number;
  requestMb: number;
  expected: { admit: true } | { admit: false; reason: 'INTEGRATION_CAP' | 'STORE_CAP' | 'WEBHOOK_RESERVE' };
}

export const FXT_SYNC_001: BudgetFixture[] = [
  {
    fixtureId: 'FXT-SYNC-001/fresh-day-admits',
    decisionIds: ['SYNC-01', 'SYNC-02'],
    sourceLabel: 'synthetic store, nothing used today',
    purpose: 'SCHEDULED_SYNC',
    storeMb: 0,
    integrationMb: 0,
    requestMb: 1,
    expected: { admit: true },
  },
  {
    fixtureId: 'FXT-SYNC-001/integration-at-hard-cap',
    decisionIds: ['SYNC-02', 'SYNC-04'],
    sourceLabel: 'synthetic integration at its 25 MB cap while the store has room',
    purpose: 'SCHEDULED_SYNC',
    storeMb: 30,
    integrationMb: 25,
    requestMb: 1,
    expected: { admit: false, reason: 'INTEGRATION_CAP' },
  },
  {
    fixtureId: 'FXT-SYNC-001/other-integration-still-admitted',
    decisionIds: ['SYNC-03', 'SYNC-04'],
    sourceLabel: 'synthetic second integration while another is paused at its cap',
    purpose: 'SCHEDULED_SYNC',
    storeMb: 30,
    integrationMb: 5,
    requestMb: 1,
    expected: { admit: true },
  },
  {
    fixtureId: 'FXT-SYNC-001/scheduled-sync-cannot-use-webhook-reserve',
    decisionIds: ['SYNC-05'],
    sourceLabel: 'synthetic store with 90 MB used, inside the 10 MB webhook reserve',
    purpose: 'SCHEDULED_SYNC',
    storeMb: 90,
    integrationMb: 10,
    requestMb: 1,
    expected: { admit: false, reason: 'WEBHOOK_RESERVE' },
  },
  {
    fixtureId: 'FXT-SYNC-001/webhook-reconciliation-uses-reserve',
    decisionIds: ['SYNC-05'],
    sourceLabel: 'synthetic webhook reconciliation inside the reserve',
    purpose: 'WEBHOOK_RECONCILIATION',
    storeMb: 90,
    integrationMb: 10,
    requestMb: 1,
    expected: { admit: true },
  },
  {
    fixtureId: 'FXT-SYNC-001/webhook-reconciliation-never-passes-store-cap',
    decisionIds: ['SYNC-05', 'SYNC-06'],
    sourceLabel: 'synthetic webhook reconciliation at the 100 MB store cap',
    purpose: 'WEBHOOK_RECONCILIATION',
    storeMb: 100,
    integrationMb: 10,
    requestMb: 1,
    expected: { admit: false, reason: 'STORE_CAP' },
  },
];

export interface BudgetDayFixture {
  fixtureId: string;
  decisionIds: string[];
  sourceLabel: string;
  now: string;
  timeZone: string;
  expectedBudgetDay: string;
  expectedResetAt: string;
}

/** The budget day rolls at store-local midnight, not at the 03:00 sync (SYNC-07). */
export const FXT_SYNC_001_DAYS: BudgetDayFixture[] = [
  {
    fixtureId: 'FXT-SYNC-001/cairo-before-midnight',
    decisionIds: ['SYNC-07'],
    sourceLabel: 'synthetic Cairo store at 23:30 local',
    now: '2026-01-15T21:30:00.000Z',
    timeZone: 'Africa/Cairo',
    expectedBudgetDay: '2026-01-15',
    expectedResetAt: '2026-01-15T22:00:00.000Z',
  },
  {
    fixtureId: 'FXT-SYNC-001/cairo-after-midnight-before-sync',
    decisionIds: ['SYNC-07'],
    sourceLabel: 'synthetic Cairo store at 01:00 local, before the 03:00 sync',
    now: '2026-01-15T23:00:00.000Z',
    timeZone: 'Africa/Cairo',
    expectedBudgetDay: '2026-01-16',
    expectedResetAt: '2026-01-16T22:00:00.000Z',
  },
];

export interface StaleFixture {
  fixtureId: string;
  decisionIds: string[];
  sourceLabel: string;
  hoursSinceSuccess: number | null;
  expectedFreshness: 'FRESH' | 'STALE' | 'NEVER_SYNCED';
  expectedSuppress: boolean;
}

export const FXT_SYNC_001_STALE: StaleFixture[] = [
  { fixtureId: 'FXT-SYNC-001/fresh-at-26h', decisionIds: ['SYNC-12'], sourceLabel: 'synthetic sync exactly 26 hours ago', hoursSinceSuccess: 26, expectedFreshness: 'FRESH', expectedSuppress: false },
  { fixtureId: 'FXT-SYNC-001/stale-after-26h', decisionIds: ['SYNC-12'], sourceLabel: 'synthetic sync 27 hours ago', hoursSinceSuccess: 27, expectedFreshness: 'STALE', expectedSuppress: true },
  { fixtureId: 'FXT-SYNC-001/never-synced', decisionIds: ['SYNC-12'], sourceLabel: 'synthetic connection that never synced', hoursSinceSuccess: null, expectedFreshness: 'NEVER_SYNCED', expectedSuppress: true },
];
