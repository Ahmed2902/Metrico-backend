import { describe, expect, it } from 'vitest';

import { restrictMoneyResponse } from '../../../src/middleware/money-access.middleware.js';
import { renderReportPdf } from '../../../src/modules/exports/report-pdf.js';
import { publicReportView } from '../../../src/modules/report-links/public-view.js';
import { buildReportEmail } from '../../../src/modules/report-schedules/schedule-email.js';
import { sectionView, SHEET_SECTIONS } from '../../../src/modules/reports/index.js';
import { REPORT_TYPES } from '../../../src/modules/reports/report-readiness.js';
import { adsSheet, customerSheet, monthCostsSheet } from '../../../src/modules/reports/sheet-builders.js';
import { figure, table, type Sheet } from '../../../src/modules/reports/sheet.js';

const sheet = (over: Partial<Sheet> = {}): Sheet => ({
  sheet: 1, title: 'Ads', currency: 'USD', asOf: null, comparison: { from: '2026-03-02', to: '2026-03-08', complete: true, note: null },
  figures: [figure('spend', 'Ad spend', 'MONEY', 120, { previous: 100 }), figure('left', 'Left', 'MONEY', null, { goodWhen: 'UP' }), figure('margin', 'Kept', 'PERCENT', 41.25)],
  tables: [
    table('campaigns', 'By campaign', 'No campaign.', [{ label: 'Spend', unit: 'MONEY' }, { label: 'Return', unit: 'RATIO' }, { label: 'Late', unit: 'MONEY' }], Array.from({ length: 30 }, (_, i) => ({ label: `Campaign ${i + 1}`, detail: 'Meta', values: [i, null, '-'] }))),
    table('none', 'Nothing here', 'No rows today.', [{ label: 'Spend', unit: 'MONEY' }], []),
  ],
  notes: ['A note.'], ...over,
});
const snapshot = (content: Record<string, unknown>) => ({ title: 'Ads report', period: { from: '2026-03-09', to: '2026-03-15', timezone: 'Africa/Cairo' }, version: 1, completeness: 'COMPLETE', courierMode: 'none', missing: [], content });

describe('figures of a sheet', () => {
  it('an unknown value is null, or at least its known part, and is never compared', () => {
    expect(figure('a', 'A', 'MONEY', null, { previous: 10 })).toMatchObject({ value: null, atLeast: false, changePct: null });
    expect(figure('a', 'A', 'MONEY', null, { previous: 10, known: 7 })).toMatchObject({ value: 7, atLeast: true, changePct: null });
    expect(figure('a', 'A', 'MONEY', 5, { previous: 0 }).changePct).toBeNull();
    expect(figure('a', 'A', 'MONEY', -5, { previous: -10 }).changePct).toBe(50);
  });
  it('a long list is cut, and says how many are left', () => {
    expect(sheet().tables[0]).toMatchObject({ more: 5 });
    expect(sheet().tables[0]!.rows).toHaveLength(25);
  });
});

describe('a sheet in words', () => {
  it('writes amounts, unknowns and changes', () => {
    const view = sectionView('adsReport', sheet())!;
    expect(view.rows.map((r) => [r.value, r.change])).toEqual([['$120.00', '+20%'], ['Unknown', 'no comparison'], ['41.3%', null]]);
    expect(view.tables[0]!.rows[1]).toEqual({ label: 'Campaign 2', detail: 'Meta', cells: ['$1.00', 'Unknown', '-'] });
    expect(view.notes).toEqual(['A note.', 'Changes are against 2026-03-02 to 2026-03-08.']);
  });
  it('without a whole period before there are no changes, and the reason is said', () => {
    const view = sectionView('adsReport', sheet({ comparison: { from: 'a', to: 'b', complete: false, note: 'It had only 3 orders.' } }))!;
    expect(view.rows.every((r) => r.change === null)).toBe(true);
    expect(view.notes.at(-1)).toBe('It had only 3 orders.');
  });
  it('the email has the first five rows, says the rest is in the report, and escapes names', () => {
    const content = { adsReport: sheet({ tables: [table('x', 'By campaign', '', [{ label: 'Spend', unit: 'MONEY' }], Array.from({ length: 7 }, () => ({ label: '<b>Sale</b>', detail: null, values: [1] }))), sheet().tables[1]!] }) };
    const email = buildReportEmail({ snapshot: snapshot(content), linkUrl: null, pdfAttached: false, unsubscribeUrl: null, openUrl: 'https://app.example' });
    expect(email.text.match(/<b>Sale<\/b>: Spend \$1\.00/g)).toHaveLength(5);
    expect(email.text).toContain('2 more in the full report.');
    expect(email.text).toContain('No rows today.');
    expect(email.html).not.toContain('<b>Sale</b>');
  });
  it('prints, and a public link keeps every cell but the rows of a few customers', () => {
    const few = sheet({ tables: [{ ...sheet().tables[0]!, rows: [{ label: 'Many', detail: null, values: [9, 1.5, '-'] }, { label: 'Few', detail: null, values: [2, 1, '-'], lowSample: true }] }] });
    expect(renderReportPdf({ ...snapshot({ adsReport: few }), id: 'r', type: 'ADS_REPORT', supersedesId: null, correctionReason: null, createdAt: '2026-03-16T07:00:00Z', sources: [] }).subarray(0, 5).toString()).toBe('%PDF-');
    const view = JSON.stringify(publicReportView({ ...snapshot({ adsReport: few }), type: 'ADS_REPORT', isLatest: true, createdAt: '', sources: [] }, { expiresAt: null }));
    expect(view).toContain('[9,1.5,"-"]');
    expect(view).not.toContain('Few');
  });
});

describe('who sees a sheet', () => {
  it('a Viewer gets none of them, in any report', () => {
    const used = Object.values(REPORT_TYPES).flatMap((t) => t.sections.map((s) => s.section));
    for (const section of SHEET_SECTIONS) {
      expect(used).toContain(section);
      let sent: unknown;
      const res = { json: (body: unknown) => (sent = body), setHeader: () => undefined };
      restrictMoneyResponse({ context: { role: 'VIEWER' }, originalUrl: '/v1/stores/s/reports/r' } as never, res as never, () => undefined);
      res.json({ title: 'x', content: { [section]: sheet() } });
      expect(JSON.stringify(sent), section).not.toMatch(/Campaign|120/);
    }
  });
});

describe('the builders', () => {
  const money = (spend: number, net: number, orders: number) => ({ revenueBasis: { applied: 'ORDER_PLACED', pendingDelivery: null }, total: { orders, adSpend: { amount: spend, knownAmount: spend }, revenue: { netRevenue: { amount: net } }, contributionAfterAds: { amount: null } } });
  const ads = { currency: 'USD', channels: [{ provider: 'META', connected: true, spend: { amount: null, knownAmount: 40 }, shopify: { revenue: null, roas: null, orders: null }, providerReported: { purchaseValue: 10 } }, { provider: 'TIKTOK', connected: false, spend: { amount: 0, knownAmount: 0 }, shopify: {}, providerReported: {} }], firstParty: { ordersWithEvidence: 0, orders: 0 } };
  it('ads: a campaign in a currency without a rate has no spend, a channel that is not connected is left out, nothing is divided by 0', () => {
    const campaign = { entity: { name: null, account: { provider: 'META' } }, currency: 'EUR', current: { spend: 12 }, breakEven: null };
    const built = adsSheet({ ads, campaigns: [campaign], campaignTotal: 1, money: money(0, 50, 0), before: money(10, 50, 5), comparison: { from: 'a', to: 'b', complete: false, note: 'n' } } as never);
    expect(built.tables[0]!.rows).toEqual([{ label: 'Meta', detail: null, values: [null, null, null, null, 10] }]);
    expect(built.tables[1]!.rows).toEqual([{ label: 'Unnamed campaign', detail: 'Meta', values: [null, null, null, null, null] }]);
    expect(built.figures.map((f) => f.value)).toEqual([0, 50, null, null, null]);
    expect(built.figures.every((f) => f.changePct === null)).toBe(true);
  });
  it('customers: without customers on the orders the counts are Unknown, not 0, and the way out is said', () => {
    const none = { value: 0, previous: null };
    const built = customerSheet({
      currency: 'USD', identity: { state: 'NOT_CAPTURED', why: { cause: 'X', message: 'Not read.', nextStep: 'Switch it on.' } }, courier: { mode: 'NO_COURIER' }, previous: null,
      period: { orders: 4, newOrders: 3, returningOrders: 1, unknownOrders: 0, returningCustomers: 0, netRevenue: { new: { amount: 9 }, returning: { amount: 3 } }, aov: { new: 3, returning: 3 } },
      summary: { customers: none, newCustomers: none, salesPerCustomer: none, costPerNewCustomer: none, profitPerCustomer: none }, breakdowns: { firstProduct: { groups: [], otherGroups: 0 } },
    } as never, { from: 'a', to: 'b', complete: true, note: null });
    expect(built.figures.every((f) => f.value === null)).toBe(true);
    expect(built.tables[0]!.rows.map((r) => r.values[0])).toEqual([3, 1]);
    expect(built.notes[0]).toBe('Not read. Switch it on.');
  });
  it('the costs of a month: salaries are one line without a name, and a bill that cannot be converted is Unknown', () => {
    const month = (total: number | null, notConverted = 0) => ({ total, paid: 0, stillToPay: total ?? 0, late: 0, notConverted });
    const row = (kind: string, name: string, of: ReturnType<typeof month>, vat: unknown = null) => ({ kind, name, month: of, vat, inProfit: { amount: 1, knownAmount: 1 } });
    const kind = (name: string, bills: ReturnType<typeof month>) => ({ kind: name, inProfit: { amount: 1, knownAmount: 1 }, bills });
    const built = monthCostsSheet({
      currency: 'EGP', today: '2026-04-02', items: [row('SALARY', 'Mona, packing', month(900)), row('RENT', 'Shop rent', month(null, 1), { amount: null })],
      totals: { inProfit: { amount: null, knownAmount: 901 }, bills: { ...month(null, 1), paid: 900 }, byKind: [kind('SALARY', month(900)), kind('RENT', month(null, 1))] },
    } as never);
    expect(JSON.stringify(built)).not.toContain('Mona');
    expect(built.tables[0]!.rows).toEqual([{ label: 'Salaries', detail: null, values: [1, 900, 900, '-'] }, { label: 'Rent', detail: null, values: [1, null, null, null] }]);
    expect(built.tables[1]!.rows).toEqual([{ label: 'Shop rent', detail: 'Rent', values: [null, null, null] }]);
    expect(built.figures[0]).toMatchObject({ value: 901, atLeast: true });
  });
});
