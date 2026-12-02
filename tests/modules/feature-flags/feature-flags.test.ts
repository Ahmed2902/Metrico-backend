import { describe, expect, it } from 'vitest';

import {
  buildFlagChange,
  isRolloutEnabled,
  ROLLOUT_KEYS,
} from '../../../src/modules/feature-flags/feature-flags.js';

describe('rollout flags', () => {
  it('defaults to disabled with no row, unknown key or unavailable state', () => {
    expect(isRolloutEnabled([], 'canonical-finance-read')).toBe(false);
    expect(isRolloutEnabled(null, 'canonical-finance-read')).toBe(false);
    expect(isRolloutEnabled([{ key: 'made-up', enabled: true }], 'made-up')).toBe(false);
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
