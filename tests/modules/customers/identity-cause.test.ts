import { describe, expect, it } from 'vitest';

import { identityCause } from '../../../src/modules/customers/identity-cause.js';

describe('why customers are not captured', () => {
  const base = { customerSyncEnabled: true, lastImportMode: 'BACKFILL', lastImportWasDenied: false };
  it('names the switch first', () => {
    expect(identityCause({ ...base, customerSyncEnabled: false }).cause).toBe('SYNC_SWITCHED_OFF');
  });
  it('names the missing Shopify approval when the last import ran without customer fields or was denied', () => {
    expect(identityCause({ ...base, lastImportMode: 'BACKFILL_BASIC' }).cause).toBe('SHOPIFY_APPROVAL_MISSING');
    expect(identityCause({ ...base, lastImportWasDenied: true }).cause).toBe('SHOPIFY_APPROVAL_MISSING');
    expect(identityCause({ ...base, lastImportMode: 'BACKFILL_BASIC' }).nextStep).toContain('protected customer data');
  });
  it('points at a re-import when the import was fine, and admits it when nothing explains the gap', () => {
    expect(identityCause(base).cause).toBe('ORDERS_SYNCED_BEFORE_SWITCH_ON');
    expect(identityCause({ ...base, lastImportMode: null }).cause).toBe('NOT_KNOWN');
  });
});
