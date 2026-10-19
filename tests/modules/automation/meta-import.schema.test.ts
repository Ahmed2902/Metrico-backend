import { describe, expect, it } from 'vitest';
import {
  metaDailySchema,
  validateImportTime,
} from '../../../src/modules/automation/meta-import.schema.js';

const now = new Date('2026-10-19T10:00:00Z');
const row = {
  version: 1,
  level: 'account',
  account_id: 'act_1234',
  account_name: 'Example account',
  account_currency: 'EGP',
  date_start: '2026-10-18',
  date_stop: '2026-10-18',
  spend: '12.340000',
  impressions: '1000',
  clicks: '15',
  observed_at: now.toISOString(),
};
describe('external daily account report contract', () => {
  it('accepts Meta string metrics, preserves zero and normalizes account identifiers', () => {
    expect(metaDailySchema.parse(row)).toMatchObject({
      account_id: '1234',
      spend: '12.340000',
      clicks: '15',
    });
    expect(metaDailySchema.parse({ ...row, spend: 0, impressions: 0, clicks: 0 }).spend).toBe('0');
  });
  it.each([
    { level: 'campaign' },
    { date_stop: '2026-10-19' },
    { date_start: '2026-02-30', date_stop: '2026-02-30' },
    { spend: -1 },
    { spend: '1e20' },
    { spend: '' },
    { spend: '1.0000001' },
    { impressions: '1.5' },
    { clicks: null },
    { account_currency: '' },
    { account_id: '123abc' },
    { observed_at: 'yesterday' },
    { storeId: 'another-store' },
    { access_token: 'must-not-be-stored' },
    { email: 'customer@example.com' },
  ])('rejects invalid, ambiguous or extra data: %j', (change) => {
    expect(metaDailySchema.safeParse({ ...row, ...change }).success).toBe(false);
  });
  it('rejects delayed and future snapshots without inventing observation time', () => {
    expect(validateImportTime(metaDailySchema.parse(row), now)).toBeNull();
    expect(
      validateImportTime(
        metaDailySchema.parse({ ...row, observed_at: '2026-10-01T10:00:00Z' }),
        now,
      ),
    ).toMatch(/seven days/);
    expect(
      validateImportTime(
        metaDailySchema.parse({ ...row, observed_at: '2026-10-19T11:00:00Z' }),
        now,
      ),
    ).toMatch(/five minutes/);
  });
});
