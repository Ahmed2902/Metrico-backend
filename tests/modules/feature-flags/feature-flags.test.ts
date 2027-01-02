import { describe, expect, it } from 'vitest';

import {
  buildFlagChange,
  isRolloutEnabled,
  ROLLOUT_KEYS,
} from '../../../src/modules/feature-flags/feature-flags.js';

describe('rollout flags', () => {
  it('defaults to disabled with no row, unknown key or unavailable state', () => {
    expect(isRolloutEnabled([], 'inventory-read')).toBe(false);
    expect(isRolloutEnabled(null, 'inventory-read')).toBe(false);
    expect(isRolloutEnabled([{ key: 'made-up', enabled: true }], 'made-up')).toBe(false);
  });

  it('has the ad spend check on for every store, unless the store switched it off', () => {
    expect(isRolloutEnabled([], 'ad-spend-freshness')).toBe(true);
    expect(isRolloutEnabled(null, 'ad-spend-freshness')).toBe(true);
    expect(isRolloutEnabled([{ key: 'ad-spend-freshness', enabled: false }], 'ad-spend-freshness')).toBe(false);
    // Each store can still switch it off.
    expect(isRolloutEnabled([{ key: 'profit-and-loss', enabled: false }], 'profit-and-loss')).toBe(false);
    expect(ROLLOUT_KEYS.filter((key) => isRolloutEnabled([], key))).toEqual(['ad-spend-freshness', 'profit-and-loss', 'month-closing', 'who-owes-what', 'vat-report', 'courier-profit', 'tracking-number-match']);
  });

  it('enables only the registered key that is on', () => {
    const rows = [{ key: ROLLOUT_KEYS[0], enabled: true }];
    expect(isRolloutEnabled(rows, ROLLOUT_KEYS[0])).toBe(true);
    expect(isRolloutEnabled(rows, ROLLOUT_KEYS[1])).toBe(false);
  });

  it('rejects unregistered keys and records old and new state', () => {
    expect(() => buildFlagChange('s1', 'made-up', null, true, 'u1')).toThrow();
    const change = buildFlagChange('s1', 'inventory-read', false, true, 'u1', new Date(0));
    expect(change).toMatchObject({ previous: false, next: true, actorUserId: 'u1' });
  });
});
