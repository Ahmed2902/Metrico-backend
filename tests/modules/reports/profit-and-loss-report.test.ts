import { describe, expect, it } from 'vitest';

import { renderReportPdf } from '../../../src/modules/exports/report-pdf.js';
import { publicReportView } from '../../../src/modules/report-links/public-view.js';
import { buildReportEmail } from '../../../src/modules/report-schedules/schedule-email.js';
import { profitAndLossView } from '../../../src/modules/reports/index.js';

const line = (over: Record<string, unknown>) => ({ section: 'SALES', kind: 'LINE', sign: 1, id: null, amount: 0, knownAmount: 0, state: 'KNOWN', missing: [], notes: [], category: null, previous: 0, previousState: 'KNOWN', change: 0, changePercent: null, hasDetail: true, ...over });
const statement = {
  month: '2026-03', currency: 'EGP', revenue: { basis: 'ORDER_PLACED', assumed: true, note: 'Sales are assumed when the order is placed.' },
  lines: [
    line({ key: 'grossSales', label: 'Gross sales', amount: 100000, knownAmount: 100000, previous: 80000, change: 20000, changePercent: 25 }),
    line({ key: 'productCosts', label: 'Product costs', section: 'PRODUCT', sign: -1, amount: null, knownAmount: 34000, state: 'PARTIAL', previous: null, previousState: 'UNKNOWN', change: null, missing: [{ code: 'PRODUCT_COST', count: 3, fixPath: '/app/finance?tab=costs' }] }),
    line({ key: 'ads:META', label: 'Meta ads', section: 'ADS', sign: -1, amount: 9000.5, knownAmount: 9000.5, previous: null, previousState: 'NONE', change: null, notes: [{ code: 'ADS_KNOWN_UP_TO', date: '2026-03-30' }] }),
    line({ key: 'expense:x', label: 'Rent <HQ>', section: 'EXPENSES', sign: -1, amount: null, knownAmount: 0, state: 'UNKNOWN', missing: [{ code: 'SOMETHING_NEW', count: null, fixPath: null }] }),
    line({ key: 'netProfit', label: 'Net profit', section: 'EXPENSES', kind: 'TOTAL', sign: 0, amount: null, knownAmount: 56999.5, state: 'PARTIAL', previous: -500, change: null, missing: [{ code: 'PRODUCT_COST', count: 3, fixPath: null }] }),
  ],
};
const snapshot = { title: 'Profit and loss', period: { from: '2026-03-01', to: '2026-03-31', timezone: 'Africa/Cairo' }, version: 1, completeness: 'COMPLETE', courierMode: 'none', missing: [], content: { profitAndLoss: statement } };
const email = (content: unknown = snapshot.content) => buildReportEmail({ snapshot: { ...snapshot, content }, linkUrl: null, pdfAttached: true, unsubscribeUrl: null, openUrl: 'https://app.example/reports' });

describe('the words of a saved profit and loss (AHM-325)', () => {
  it('keeps the order of the server, one number of decimals, and never shows a part of a total', () => {
    const view = profitAndLossView(statement);
    expect(view.sections.map((s) => [s.title, s.rows.map((r) => r.key)])).toEqual([['Sales', ['grossSales']], ['Products', ['productCosts']], ['Ads', ['ads:META']], ['Expenses', ['expense:x', 'netProfit']]]);
    const rows = new Map(view.sections.flatMap((s) => s.rows).map((r) => [r.key, r]));
    expect(rows.get('grossSales')).toMatchObject({ value: '100,000.00', previous: '80,000.00', change: '+20,000.00 (+25%)' });
    expect(rows.get('productCosts')).toMatchObject({ value: 'At least 34,000.00', previous: 'Unknown', change: '-', remarks: ['3 sold units have no product cost.'] });
    expect(rows.get('ads:META')).toMatchObject({ value: '9,000.50', previous: 'None', remarks: ['Ad spend known up to 2026-03-30.'] });
    expect(rows.get('expense:x')).toMatchObject({ value: 'Unknown', remarks: ['Something this line needs is missing.'] });
    expect(rows.get('netProfit')).toMatchObject({ value: 'Unknown', previous: '-500.00', total: true });
    expect(view.unknownTotals).toEqual(['Net profit']);
  });

  it('a statement in whole amounts has no decimals; no change is said in words', () => {
    const [row] = profitAndLossView({ currency: 'EGP', lines: [line({ key: 'a', label: 'A', amount: 5000, knownAmount: 5000, previous: 5000 })] }).sections[0]!.rows;
    expect(row).toMatchObject({ value: '5,000', previous: '5,000', change: 'No change' });
  });

  it('the email says an Unknown total before the lines, and escapes names', () => {
    const mail = email();
    expect(mail.subject).toBe('Profit and loss, 2026-03-01 to 2026-03-31');
    expect(mail.text.indexOf('Unknown this month: Net profit')).toBeGreaterThan(0);
    expect(mail.text.indexOf('Unknown this month: Net profit')).toBeLessThan(mail.text.indexOf('Gross sales'));
    expect(mail.text).not.toContain('56,999');
    expect(mail.text).toContain('Sales are assumed when the order is placed.');
    expect(mail.html).toContain('Rent &lt;HQ&gt;');
    expect(mail.html).not.toContain('Rent <HQ>');
  });

  it('the PDF is written as a statement', () => {
    const pdf = renderReportPdf({ ...snapshot, id: 'r', type: 'PROFIT_AND_LOSS', supersedesId: null, correctionReason: null, createdAt: '2026-04-01T07:00:00Z', sources: [] });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('a public link carries the lines without the paths of the app', () => {
    const view = publicReportView({ ...snapshot, type: 'PROFIT_AND_LOSS', isLatest: true, createdAt: '', sources: [] }, { expiresAt: null });
    expect(JSON.stringify(view)).toContain('Net profit');
    expect(JSON.stringify(view)).not.toContain('/app/');
  });

  it('a Viewer gets nothing of the section, whatever its field names are', async () => {
    const { restrictMoneyResponse } = await import('../../../src/middleware/money-access.middleware.js');
    let sent: unknown;
    const res = { json: (body: unknown) => (sent = body), setHeader: () => undefined };
    restrictMoneyResponse({ context: { role: 'VIEWER' }, originalUrl: '/v1/stores/s/reports/r' } as never, res as never, () => undefined);
    res.json({ title: 'Profit and loss', content: snapshot.content });
    expect(JSON.stringify(sent)).not.toMatch(/100000|34000|9000\.5|-500/);
  });

  it('says how sales are counted with a courier, and how many were on the way', () => {
    const revenue = { basis: 'DELIVERED', assumed: false, note: 'Sales are counted on delivery.' };
    expect(profitAndLossView({ lines: [], revenue: { ...revenue, pending: { orders: 2, netRevenue: 90, unknownOrders: 0 } } }).assumed).toBe('Sales are counted on delivery. 2 orders were still on the way and not counted.');
    expect(profitAndLossView({ lines: [], revenue: { ...revenue, pending: { orders: 0, netRevenue: 0, unknownOrders: 0 } } }).assumed).toBe('Sales are counted on delivery.');
  });
});
