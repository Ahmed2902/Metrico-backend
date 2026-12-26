import { afterEach, describe, expect, it, vi } from 'vitest';

import { expenseService } from '../../../src/modules/costs/index.js';
import { EXPENSE_COLUMNS } from '../../../src/modules/exports/export.datasets.js';
import { ExportService } from '../../../src/modules/exports/export.service.js';

const service = () => new ExportService({ storeInfo: async () => ({ id: 's', ianaTimezone: 'Africa/Cairo' }) } as never, undefined, () => new Date('2026-03-10T10:00:00Z'));
const row = { name: 'Team X', kind: 'EXPENSE', groupName: 'Salaries', category: 'OPERATIONS', departmentName: null, amount: 5000, currencyCode: 'EGP', repeat: 'MONTHLY', payDay: 28, coversMonth: 'SAME', startDate: '2026-01-01', endDate: null, state: 'ACTIVE', trackPayments: false, vatPercent: 14, vatOnTop: true, nextPayment: { date: '2026-03-28', status: 'UPCOMING' }, notes: 'secret note', paidTo: 'Sara' };

afterEach(() => vi.restoreAllMocks());
describe('the export of expenses', () => {
  it('writes the list with its filters, without notes or who is paid', async () => {
    vi.spyOn(expenseService, 'requireEnabled').mockResolvedValue();
    const list = vi.spyOn(expenseService, 'list').mockResolvedValue({ items: [row], pagination: { page: 1, limit: 100, total: 1, pages: 1 } } as never);
    const file = await service().table('s', 'expenses', 'csv', { state: 'ACTIVE', limit: '5' });
    const parts: string[] = [];
    for await (const chunk of file.chunks()) parts.push(chunk.toString());
    expect(list).toHaveBeenCalledWith('s', { state: 'ACTIVE', page: 1, limit: 100 });
    expect(parts.join('').split('\r\n')[1]).toBe('Team X,Yes,Salaries,OPERATIONS,,5000,EGP,Every month,28,No,2026-01-01,,ACTIVE,No,2026-03-28,UPCOMING,14,Yes');
    expect(parts.join('')).not.toMatch(/secret|Sara/);
    expect(EXPENSE_COLUMNS.map((c) => c.header).join()).not.toMatch(/note|paid to/i);
  });
  it('is refused while expenses are off', async () => {
    vi.spyOn(expenseService, 'requireEnabled').mockRejectedValue(Object.assign(new Error('off'), { code: 'EXPENSES_NOT_ENABLED' }));
    await expect(service().table('s', 'expenses', 'csv', {})).rejects.toMatchObject({ code: 'EXPENSES_NOT_ENABLED' });
  });
});
