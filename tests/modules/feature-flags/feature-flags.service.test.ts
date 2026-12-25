import { describe, expect, it, vi } from 'vitest';

import { ROLLOUT_KEYS } from '../../../src/modules/feature-flags/feature-flags.js';
import type { FeatureFlagRepository } from '../../../src/modules/feature-flags/feature-flags.repository.js';
import { FeatureFlagService } from '../../../src/modules/feature-flags/feature-flags.service.js';

function setup(rows = [] as Array<{ key: string; enabled: boolean }>) {
  const repository = {
    list: vi.fn().mockResolvedValue(rows),
    set: vi.fn().mockResolvedValue({ previous: null, next: true }),
  } as unknown as FeatureFlagRepository;
  return { service: new FeatureFlagService(repository), repository };
}

describe('FeatureFlagService', () => {
  it('lists every registered key, off by default but for the ad spend check', async () => {
    const flags = await setup().service.list('s1');
    expect(Object.keys(flags)).toEqual([...ROLLOUT_KEYS]);
    expect(ROLLOUT_KEYS.filter((key) => flags[key])).toEqual(['ad-spend-freshness']);
  });

  it('reports only the store override that is on', async () => {
    const { service } = setup([{ key: 'inventory-read', enabled: true }]);
    expect(await service.isEnabled('s1', 'inventory-read')).toBe(true);
    expect(await service.isEnabled('s1', 'frontend-read-path')).toBe(false);
  });

  it('uses the default on unreadable state, and is off for unknown keys', async () => {
    const { service, repository } = setup();
    expect(await service.isEnabled('s1', 'made-up')).toBe(false);
    (repository.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('db'));
    expect(await service.isEnabled('s1', 'inventory-read')).toBe(false);
    // On for every store, so a failed read must not bring the wrong zeros back.
    expect(await service.isEnabled('s1', 'ad-spend-freshness')).toBe(true);
  });

  it('the strict check throws when the state cannot be read, and otherwise answers the same', async () => {
    const { service, repository } = setup([{ key: 'expenses', enabled: true }]);
    expect(await service.isEnabledOrThrow('s1', 'expenses')).toBe(true);
    expect(await service.isEnabledOrThrow('s1', 'inventory-read')).toBe(false);
    (repository.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('db'));
    await expect(service.isEnabledOrThrow('s1', 'expenses')).rejects.toThrow('db');
  });

  it('rejects writes for unregistered keys without touching storage', async () => {
    const { service, repository } = setup();
    await expect(service.set('s1', 'made-up', true, 'u1')).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(repository.set).not.toHaveBeenCalled();
  });

  it('writes registered keys with the actor', async () => {
    const { service, repository } = setup();
    await service.set('s1', 'inventory-read', true, 'u1');
    expect(repository.set).toHaveBeenCalledWith('s1', 'inventory-read', true, 'u1');
  });

  it.each(['order-discount-net'])('refuses to switch on %s, which is not ready, for an owner too, and always lets it be switched off', async (key) => {
    const { service, repository } = setup();
    await expect(service.set('s1', key, true, 'owner')).rejects.toMatchObject({ statusCode: 409, code: 'ROLLOUT_NOT_READY' });
    expect(repository.set).not.toHaveBeenCalled();
    await service.set('s1', key, false, 'owner');
    expect(repository.set).toHaveBeenCalledWith('s1', key, false, 'owner');
  });
});
