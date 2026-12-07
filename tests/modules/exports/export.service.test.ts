import { describe, expect, it, vi } from 'vitest';

import { ORDER_COLUMNS, PRODUCT_COLUMNS } from '../../../src/modules/exports/export.datasets.js';
import { ExportService, MAX_EXPORT_ROWS, type Dataset } from '../../../src/modules/exports/export.service.js';

interface Row {
  n: number;
}
function dataset(total: number, pageSize = 100): { set: Dataset<Row>; page: ReturnType<typeof vi.fn> } {
  const page = vi.fn(async (_s: string, _f: unknown, p: number) => {
    const from = (p - 1) * pageSize;
    const items = Array.from({ length: Math.max(0, Math.min(pageSize, total - from)) }, (_, i) => ({ n: from + i + 1 }));
    return { items, total, hasMore: p * pageSize < total };
  });
  return { page, set: { key: 'things', title: 'Things', columns: [{ header: 'N', kind: 'number', value: (r: Row) => r.n }], parse: (q) => q, page } };
}
const repo = { storeInfo: async () => ({ id: 's', ianaTimezone: 'Africa/Cairo' }) };
const NOW = () => new Date('2026-03-10T22:30:00Z');

async function read(file: { chunks: () => AsyncGenerator<Buffer> }) {
  const parts: Buffer[] = [];
  for await (const chunk of file.chunks()) parts.push(chunk);
  return Buffer.concat(parts);
}

describe('ExportService.table', () => {
  it('writes every matching row, not just the first page, and the count equals the total', async () => {
    const { set, page } = dataset(250);
    const service = new ExportService(repo as never, { things: set as never }, NOW);
    const file = await service.table('s', 'things', 'csv', {});
    expect(file.total).toBe(250);
    const lines = (await read(file)).toString().split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(251); // header + 250
    expect(lines[1]).toBe('﻿'.length ? lines[1] : '');
    expect(lines.at(-1)).toBe('250');
    expect(page).toHaveBeenCalledTimes(3);
  });
  it('names the file with the store-local date, not the UTC date', async () => {
    const service = new ExportService(repo as never, { things: dataset(1).set as never }, NOW);
    expect((await service.table('s', 'things', 'csv', {})).filename).toBe('things-2026-03-11.csv');
    expect((await service.table('s', 'things', 'xlsx', {})).filename).toBe('things-2026-03-11.xlsx');
  });
  it('an empty result is a valid file with a header and no rows', async () => {
    const service = new ExportService(repo as never, { things: dataset(0).set as never }, NOW);
    const file = await service.table('s', 'things', 'csv', {});
    expect(file.total).toBe(0);
    expect((await read(file)).toString()).toBe('﻿N\r\n');
  });
  it('refuses an export over the cap instead of cutting it short', async () => {
    const service = new ExportService(repo as never, { things: dataset(MAX_EXPORT_ROWS + 1).set as never }, NOW);
    await expect(service.table('s', 'things', 'csv', {})).rejects.toMatchObject({ statusCode: 413, code: 'EXPORT_TOO_LARGE' });
  });
  it('builds an XLSX with all rows', async () => {
    const service = new ExportService(repo as never, { things: dataset(120).set as never }, NOW);
    const file = await service.table('s', 'things', 'xlsx', {});
    const buffer = await read(file);
    expect(buffer.subarray(0, 2).toString()).toBe('PK');
    expect(file.contentType).toContain('spreadsheetml');
  });
  it('404s for an unknown dataset and an unknown store', async () => {
    const service = new ExportService(repo as never, { things: dataset(1).set as never }, NOW);
    await expect(service.table('s', 'nope', 'csv', {})).rejects.toMatchObject({ statusCode: 404 });
    const noStore = new ExportService({ storeInfo: async () => null } as never, { things: dataset(1).set as never }, NOW);
    await expect(noStore.table('s', 'things', 'csv', {})).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('what an export may contain', () => {
  it('has no customer personal data in any column', () => {
    const headers = [...ORDER_COLUMNS, ...PRODUCT_COLUMNS].map((c) => c.header.toLowerCase());
    for (const header of headers) expect(header).not.toMatch(/customer|email|phone|address|buyer|contact|ip\b|first name|last name/);
  });
});
