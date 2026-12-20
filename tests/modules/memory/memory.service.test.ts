import { describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ isEnabled: vi.fn() }));
vi.mock('../../../src/modules/feature-flags/index.js', () => ({ featureFlagService: flags }));

import { looksSensitive } from '../../../src/modules/memory/memory.schema.js';
import { MemoryService } from '../../../src/modules/memory/memory.service.js';

const row = (over: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  storeId: 's',
  kind: 'DECISION',
  title: 'Paused Broad ad set',
  body: 'ROAS under break-even for 7 days.',
  source: 'AI',
  sourceClient: 'Claude',
  createdByUserId: 'u',
  relatedType: 'CAMPAIGN',
  relatedId: 'c1',
  relatedLabel: 'Broad',
  occurredOn: new Date('2026-12-19T00:00:00Z'),
  followUpOn: new Date('2026-12-26T00:00:00Z'),
  archivedAt: null,
  createdAt: new Date('2026-12-19T10:00:00Z'),
  updatedAt: new Date('2026-12-19T10:00:00Z'),
  ...over,
});

function service() {
  const repository = { create: vi.fn().mockResolvedValue(row()), update: vi.fn().mockResolvedValue(row()), list: vi.fn().mockResolvedValue({ items: [row()], total: 1 }), remove: vi.fn().mockResolvedValue(true) };
  return { repository, service: new MemoryService(repository as never) };
}
const input = { kind: 'DECISION' as const, title: 'Paused Broad ad set', body: 'ROAS under break-even for 7 days.' };

describe('Store memory', () => {
  it('refuses card numbers, emails, passwords and tokens', () => {
    expect(looksSensitive('call me at a@b.com')).toBe(true);
    expect(looksSensitive('card 4242424242424242')).toBe(true);
    expect(looksSensitive('password: hunter2hunter2')).toBe(true);
    expect(looksSensitive('token sk_live_abcdefghijklmnop1234')).toBe(true);
    expect(looksSensitive('Raised Meta budget from 50 to 70 a day')).toBe(false);
  });

  it('lets a person save without the AI switch, and rejects sensitive text', async () => {
    flags.isEnabled.mockResolvedValue(false);
    const { service: s, repository } = service();
    const saved = await s.create('s', input, { source: 'USER', userId: 'u' });
    expect(saved.followUpOn).toBe('2026-12-26');
    expect(repository.create).toHaveBeenCalledWith('s', input, { source: 'USER', userId: 'u', client: null });
    await expect(s.create('s', { ...input, body: 'email jo@example.com' }, { source: 'USER', userId: 'u' })).rejects.toMatchObject({ code: 'MEMORY_SENSITIVE_TEXT' });
  });

  it('refuses every AI write while the owner has the switch off, and allows it when on', async () => {
    const { service: s, repository } = service();
    flags.isEnabled.mockResolvedValue(false);
    const ai = { source: 'AI' as const, userId: 'u', client: 'Claude' };
    await expect(s.create('s', input, ai)).rejects.toMatchObject({ code: 'MEMORY_AI_WRITE_DISABLED' });
    await expect(s.update('s', 'id', { title: 'x' }, ai)).rejects.toMatchObject({ code: 'MEMORY_AI_WRITE_DISABLED' });
    await expect(s.archiveByAi('s', 'id')).rejects.toMatchObject({ code: 'MEMORY_AI_WRITE_DISABLED' });
    expect(repository.create).not.toHaveBeenCalled();
    flags.isEnabled.mockResolvedValue(true);
    await s.create('s', input, ai);
    expect(repository.create).toHaveBeenCalledWith('s', input, { source: 'AI', userId: 'u', client: 'Claude' });
  });

  it('lets an AI archive but never delete, and reports a missing entry', async () => {
    flags.isEnabled.mockResolvedValue(true);
    const { service: s, repository } = service();
    await s.archiveByAi('s', 'id');
    expect(repository.update).toHaveBeenCalledWith('s', 'id', { archived: true });
    expect(repository.remove).not.toHaveBeenCalled();
    repository.update.mockResolvedValue(null);
    await expect(s.archiveByAi('s', 'gone')).rejects.toMatchObject({ code: 'MEMORY_NOT_FOUND' });
  });

  it('shows the AI switch state with the list', async () => {
    flags.isEnabled.mockResolvedValue(true);
    const { service: s } = service();
    expect(await s.list('s', { includeArchived: false, limit: 50, offset: 0 })).toMatchObject({ total: 1, aiWriteEnabled: true });
  });
});
