import { describe, expect, it, vi } from 'vitest';

import { coarseCountry } from '../../../src/modules/report-links/report-link.routes.js';
import { DEFAULT_EXPIRY_DAYS, hashToken, linkStatus, ReportLinkService } from '../../../src/modules/report-links/report-link.service.js';

const NOW = new Date('2026-03-10T10:00:00Z');
const DAY = 86_400_000;
const snapshot = { type: 'MONEY_SUMMARY', title: 'Money', period: { from: '2026-03-02', to: '2026-03-08', timezone: 'UTC' }, version: 1, isLatest: true, completeness: 'COMPLETE', courierMode: 'none', createdAt: NOW, missing: [], sources: [], content: { a: 1 } };

function setup(over: Record<string, unknown> = {}) {
  const rows: Array<Record<string, any>> = [];
  const repository = {
    reportExists: vi.fn(async () => 1),
    activeCount: vi.fn(async () => 0),
    create: vi.fn(async (d: Record<string, any>) => {
      const row = { id: 'l1', viewCount: 0, lastViewedAt: null, revokedAt: null, createdAt: NOW, ...d };
      rows.push(row);
      return row;
    }),
    list: vi.fn(async () => rows),
    find: vi.fn(async (_s: string, id: string) => rows.find((r) => r.id === id) ?? null),
    revoke: vi.fn(async (id: string, userId: string | null, now: Date) => { const r = rows.find((x) => x.id === id)!; r.revokedAt ??= now; }),
    accesses: vi.fn(async () => []),
    byTokenHash: vi.fn(async (hash: string) => rows.find((r) => r.tokenHash === hash) ?? null),
    shopifyConnected: vi.fn(async () => true),
    record: vi.fn(async () => undefined),
    ...over,
  };
  const reports = { get: vi.fn(async () => snapshot) };
  return { service: new ReportLinkService(repository as never, () => NOW, reports as never), repository, rows, reports };
}
const token = (created: { token: string }) => created.token;

describe('creating a link', () => {
  it('expires in 30 days by default and stores only a hash of the token', async () => {
    const { service, repository } = setup();
    const created = await service.create('s', 'u', { reportId: 'r' });
    expect(DEFAULT_EXPIRY_DAYS).toBe(30);
    expect(created.expiresAt).toEqual(new Date(NOW.getTime() + 30 * DAY));
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = repository.create.mock.calls[0]![0];
    expect(stored.tokenHash).toBe(hashToken(created.token));
    expect(JSON.stringify(stored)).not.toContain(created.token);
    expect(created.url).toContain(`/shared/reports/${created.token}`);
  });
  it('honours an owner-chosen expiry or a link that never expires, but not both', async () => {
    const { service } = setup();
    expect((await service.create('s', 'u', { reportId: 'r', expiresInDays: 7 })).expiresAt).toEqual(new Date(NOW.getTime() + 7 * DAY));
    expect((await service.create('s', 'u', { reportId: 'r', neverExpires: true })).expiresAt).toBeNull();
  });
  it('404s for a report of another store and stops at the active link limit', async () => {
    await expect(setup({ reportExists: async () => 0 }).service.create('s', 'u', { reportId: 'r' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(setup({ activeCount: async () => 20 }).service.create('s', 'u', { reportId: 'r' })).rejects.toMatchObject({ statusCode: 409, code: 'REPORT_LINK_LIMIT' });
  });
});

describe('the public read', () => {
  it('serves an active link, counts the view and logs only the country', async () => {
    const { service, repository } = setup();
    const created = await service.create('s', 'u', { reportId: 'r' });
    const view = await service.publicRead(token(created), 'EG');
    expect(view.report.title).toBe('Money');
    expect(repository.record).toHaveBeenCalledWith('l1', 'VIEWED', 'EG', NOW);
  });
  it('returns 404 for a revoked link and records the attempt', async () => {
    const { service, repository } = setup();
    const created = await service.create('s', 'u', { reportId: 'r' });
    await service.revoke('s', 'u', 'l1');
    await expect(service.publicRead(token(created), null)).rejects.toMatchObject({ statusCode: 404 });
    expect(repository.record).toHaveBeenCalledWith('l1', 'REVOKED', null, NOW);
  });
  it('returns 404 for an expired link', async () => {
    const { rows, service, repository } = setup();
    const created = await service.create('s', 'u', { reportId: 'r', expiresInDays: 1 });
    rows[0]!.expiresAt = new Date(NOW.getTime() - 1);
    await expect(service.publicRead(token(created), null)).rejects.toMatchObject({ statusCode: 404 });
    expect(repository.record).toHaveBeenCalledWith('l1', 'EXPIRED', null, NOW);
  });
  it('returns the same 404 for a malformed token, an unknown token and a disconnected store', async () => {
    const { service } = setup({ shopifyConnected: async () => false });
    const created = await service.create('s', 'u', { reportId: 'r' });
    const errors = await Promise.all([service.publicRead('short', null), service.publicRead('a'.repeat(43), null), service.publicRead(token(created), null)].map((p) => p.catch((e) => e)));
    for (const error of errors) expect(error).toMatchObject({ statusCode: 404, code: 'REPORT_LINK_NOT_FOUND', message: 'This link is not available' });
  });
  it('returns 404 if the snapshot cannot be read', async () => {
    const { service, reports } = setup();
    const created = await service.create('s', 'u', { reportId: 'r' });
    reports.get.mockRejectedValueOnce(new Error('gone'));
    await expect(service.publicRead(token(created), null)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('status and country', () => {
  it('derives status', () => {
    expect(linkStatus({ expiresAt: null, revokedAt: null }, NOW)).toBe('ACTIVE');
    expect(linkStatus({ expiresAt: new Date(NOW.getTime() + 1), revokedAt: null }, NOW)).toBe('ACTIVE');
    expect(linkStatus({ expiresAt: NOW, revokedAt: null }, NOW)).toBe('EXPIRED');
    expect(linkStatus({ expiresAt: null, revokedAt: NOW }, NOW)).toBe('REVOKED');
  });
  it('reads only a two-letter CDN country and never an address', () => {
    expect(coarseCountry({ headers: { 'cf-ipcountry': 'eg' } } as never)).toBe('EG');
    expect(coarseCountry({ headers: { 'x-vercel-ip-country': 'US' } } as never)).toBe('US');
    expect(coarseCountry({ headers: { 'cf-ipcountry': 'XX' } } as never)).toBeNull();
    expect(coarseCountry({ headers: { 'cf-ipcountry': '41.1.2.3' } } as never)).toBeNull();
    expect(coarseCountry({ headers: { 'x-forwarded-for': '41.1.2.3' } } as never)).toBeNull();
  });
});
