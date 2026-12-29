import { describe, expect, it } from 'vitest';

import { aggregateOnly, publicReportView } from '../../../src/modules/report-links/public-view.js';

describe('aggregateOnly', () => {
  it('removes order, shipment, customer and contact details wherever they appear', () => {
    const { value } = aggregateOnly({
      revenue: { value: 1200 },
      items: [{ code: 'X', count: 3, links: [{ type: 'ORDER', id: 'o1', label: '#1001' }], fix: { label: 'Fix', path: '/internal' } }],
      deep: { a: { b: { orderId: 'o2', trackingNumber: 'T1', customerEmail: 'a@b.com', phone: '01', ok: 5 } } },
    });
    const text = JSON.stringify(value);
    for (const leaked of ['#1001', 'o1', 'o2', 'T1', 'a@b.com', '"01"', '/internal']) expect(text).not.toContain(leaked);
    expect(value).toMatchObject({ revenue: { value: 1200 }, items: [{ code: 'X', count: 3 }], deep: { a: { b: { ok: 5 } } } });
  });
  it('keeps plain counts called orders or customers, only removing details', () => {
    expect(aggregateOnly({ orders: 21, customers: 14, orderCount: 3 }).value).toEqual({ orders: 21, customers: 14, orderCount: 3 });
  });
  it('removes breakdown rows built from only a few orders and says how many', () => {
    const { value, suppressed } = aggregateOnly({ byRegion: [{ region: 'Cairo', final: 40, lowSample: false }, { region: 'Siwa', final: 2, lowSample: true }, { region: 'Dakhla', final: 1, lowSample: true }] });
    expect(suppressed).toBe(2);
    expect(value).toEqual({ byRegion: [{ region: 'Cairo', final: 40, lowSample: false }], byRegionSuppressedRows: 2 });
  });
  it('keeps nulls as nulls, never zero', () => {
    expect(aggregateOnly({ rate: { state: 'NO_FINAL_ORDERS', value: null } }).value).toEqual({ rate: { state: 'NO_FINAL_ORDERS', value: null } });
  });
  it('stops at a sane depth instead of recursing forever', () => {
    const deep: Record<string, unknown> = {};
    let cursor = deep;
    for (let i = 0; i < 50; i++) cursor = (cursor.next = {}) as Record<string, unknown>;
    expect(() => aggregateOnly(deep)).not.toThrow();
  });
});

describe('publicReportView', () => {
  const snapshot = {
    type: 'MONEY_SUMMARY', title: 'Money summary', period: { from: '2026-03-02', to: '2026-03-08', timezone: 'Africa/Cairo' }, version: 1, isLatest: true, completeness: 'PARTIAL', courierMode: 'none',
    createdAt: new Date('2026-03-10T10:00:00Z'), createdByUserId: 'user-1', id: 'secret-report-id', storeId: 'secret-store',
    missing: [{ section: 'courierOutcomes', source: 'COURIER', state: 'NOT_CONNECTED', severity: 'WITHHELD', reason: 'Courier is not connected.' }],
    sources: [{ source: 'SHOPIFY', state: 'READY', lastSuccessAt: '2026-03-10T09:00:00Z' }],
    content: { commerce: { revenue: 100, orders: [{ id: 'o1' }] } },
  };
  it('shows the facts a reader needs and nothing internal', () => {
    const view = publicReportView(snapshot as never, { expiresAt: new Date('2026-04-01T00:00:00Z') });
    expect(view.report).toMatchObject({ title: 'Money summary', completeness: 'PARTIAL', courierMode: 'none', version: 1 });
    expect(view.missing).toEqual([{ section: 'courierOutcomes', severity: 'WITHHELD', reason: 'Courier is not connected.' }]);
    expect(view.sources).toEqual([{ source: 'SHOPIFY', state: 'READY' }]);
    const text = JSON.stringify(view);
    for (const internal of ['user-1', 'secret-report-id', 'secret-store', 'lastSuccessAt']) expect(text).not.toContain(internal);
  });
});

describe('public view and the review report', () => {
  it('never shows the merchant’s to-do list or recorded decisions to a link reader', async () => {
    const { aggregateOnly } = await import('../../../src/modules/report-links/public-view.js');
    const out = aggregateOnly({ review: { headline: [{ label: 'Sales', value: 5 }], actions: [{ title: 'Cut a budget' }], decisions: { recorded: [{ title: 'Private plan' }] } } }).value as { review: Record<string, unknown> };
    expect(out.review.decisions).toBeUndefined();
    expect(out.review.actions).toBeUndefined();
    expect(out.review.headline).toBeDefined();
  });
});
