import { describe, expect, it, vi } from 'vitest';

import { canChangeVisibility, canEdit, canSee, paramsSchema, nameSchema, toQueryString } from '../../../src/modules/saved-views/saved-view.js';
import { SavedViewService } from '../../../src/modules/saved-views/saved-view.service.js';

const member = { userId: 'u-member', role: 'ANALYST' as const };
const admin = { userId: 'u-admin', role: 'ADMIN' as const };
const owner = { userId: 'u-owner', role: 'OWNER' as const };

describe('who can do what', () => {
  const personal = { ownerUserId: 'u-member', visibility: 'PERSONAL' as const };
  const team = { ownerUserId: 'u-member', visibility: 'TEAM' as const };

  it('a personal view is visible to its owner only, even to an admin', () => {
    expect(canSee(member, personal)).toBe(true);
    expect(canSee(admin, personal)).toBe(false);
    expect(canSee(owner, personal)).toBe(false);
  });
  it('a team view is visible to everyone', () => {
    expect(canSee(admin, team)).toBe(true);
    expect(canSee({ userId: 'x', role: 'ANALYST' }, team)).toBe(true);
  });
  it('a team view is edited by its creator or an owner/admin, not another member', () => {
    expect(canEdit(member, team)).toBe(true);
    expect(canEdit(admin, team)).toBe(true);
    expect(canEdit(owner, team)).toBe(true);
    expect(canEdit({ userId: 'other', role: 'ANALYST' }, team)).toBe(false);
  });
  it('an admin cannot edit someone else personal view', () => {
    expect(canEdit(admin, personal)).toBe(false);
  });
  it('only the creator changes who sees a view', () => {
    expect(canChangeVisibility(member, team)).toBe(true);
    expect(canChangeVisibility(admin, team)).toBe(false);
  });
});

describe('validation', () => {
  it('accepts a flat query with scalars and short lists', () => {
    expect(paramsSchema.safeParse({ days: 30, channel: ['meta', 'tiktok'], compare: true, q: 'summer' }).success).toBe(true);
  });
  it('rejects nesting, odd keys, long strings and oversized views', () => {
    expect(paramsSchema.safeParse({ a: { b: 1 } }).success).toBe(false);
    expect(paramsSchema.safeParse({ 'a b': 1 }).success).toBe(false);
    expect(paramsSchema.safeParse({ __proto__x: 1, '1a': 2 }).success).toBe(false);
    expect(paramsSchema.safeParse({ a: 'x'.repeat(201) }).success).toBe(false);
    const big = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, ['x'.repeat(190), 'y'.repeat(190)]]));
    expect(paramsSchema.safeParse(big).success).toBe(false);
  });
  it('trims names and bounds them to 1-80 characters', () => {
    expect(nameSchema.parse('  Top ads  ')).toBe('Top ads');
    expect(nameSchema.safeParse('   ').success).toBe(false);
    expect(nameSchema.safeParse('x'.repeat(81)).success).toBe(false);
  });
  it('builds a query string, repeating keys for lists', () => {
    expect(toQueryString({ days: 30, channel: ['meta', 'tiktok'], compare: true })).toBe('days=30&channel=meta&channel=tiktok&compare=true');
  });
});

function fakeRepository(rows: Array<Record<string, unknown>> = []) {
  const stored = [...rows];
  return {
    stored,
    listVisible: vi.fn(async (_s: string, userId: string) => stored.filter((r) => r.visibility === 'TEAM' || r.ownerUserId === userId)),
    findVisible: vi.fn(async (_s: string, userId: string, id: string) => stored.find((r) => r.id === id && (r.visibility === 'TEAM' || r.ownerUserId === userId)) ?? null),
    countScope: vi.fn(async () => 0),
    nameTaken: vi.fn(async () => 0),
    create: vi.fn(async (data: Record<string, unknown>) => ({ id: 'new', createdAt: new Date(), updatedAt: new Date(), ...data })),
    update: vi.fn(async (id: string, data: Record<string, unknown>) => ({ ...stored.find((r) => r.id === id), ...data })),
    delete: vi.fn(async () => ({})),
  };
}
const row = (over: Record<string, unknown>) => ({ id: 'v1', storeId: 's', ownerUserId: 'u-member', name: 'V', area: 'ADS', visibility: 'TEAM', params: { days: 7 }, createdAt: new Date(), updatedAt: new Date(), ...over });

describe('SavedViewService', () => {
  it('another member sees a personal view as not found, not forbidden', async () => {
    const repo = fakeRepository([row({ visibility: 'PERSONAL' })]);
    const service = new SavedViewService(repo as never);
    await expect(service.get('s', admin, 'v1')).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.remove('s', admin, 'v1')).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.update('s', admin, 'v1', { name: 'x' })).rejects.toMatchObject({ statusCode: 404 });
  });
  it('lists the query string and what the caller may do', async () => {
    const service = new SavedViewService(fakeRepository([row({ params: { days: 7, channel: ['meta'] } })]) as never);
    const { views } = await service.list('s', admin);
    expect(views[0]).toMatchObject({ query: 'days=7&channel=meta', isMine: false, canEdit: true, canChangeVisibility: false });
  });
  it('another plain member cannot edit or delete a team view', async () => {
    const service = new SavedViewService(fakeRepository([row({})]) as never);
    const other = { userId: 'u-other', role: 'ANALYST' as const };
    await expect(service.update('s', other, 'v1', { name: 'x' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.remove('s', other, 'v1')).rejects.toMatchObject({ statusCode: 403 });
  });
  it('an admin may edit a team view but not share or unshare it', async () => {
    const service = new SavedViewService(fakeRepository([row({})]) as never);
    await expect(service.update('s', admin, 'v1', { name: 'Renamed' })).resolves.toMatchObject({ name: 'Renamed' });
    await expect(service.update('s', admin, 'v1', { visibility: 'PERSONAL' })).rejects.toMatchObject({ statusCode: 403 });
  });
  it('refuses a duplicate name and a full scope', async () => {
    const repo = fakeRepository();
    const service = new SavedViewService(repo as never);
    repo.nameTaken.mockResolvedValueOnce(1);
    await expect(service.create('s', member, { name: 'A', area: 'ADS', visibility: 'PERSONAL', params: {} })).rejects.toMatchObject({ statusCode: 409, code: 'SAVED_VIEW_NAME_TAKEN' });
    repo.countScope.mockResolvedValueOnce(100);
    await expect(service.create('s', member, { name: 'B', area: 'ADS', visibility: 'TEAM', params: {} })).rejects.toMatchObject({ statusCode: 409, code: 'SAVED_VIEW_LIMIT' });
  });
});
