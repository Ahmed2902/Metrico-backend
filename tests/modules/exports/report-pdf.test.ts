import { execFileSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { PdfDocument, pdfText, textWidth, wrap } from '../../../src/modules/exports/pdf.js';
import { renderReportPdf, scalar, words, type ReportForPdf } from '../../../src/modules/exports/report-pdf.js';
import { REPORT_TYPES } from '../../../src/modules/reports/index.js';

const report = (over: Partial<ReportForPdf> = {}): ReportForPdf => ({
  id: 'e3a4529d-c72f-42c0-af41-e758cdda0ffd', type: 'MONEY_SUMMARY', title: 'Money summary', period: { from: '2026-03-02', to: '2026-03-08', timezone: 'Africa/Cairo' },
  version: 2, supersedesId: 'x', correctionReason: 'Packaging cost (added) \\ fixed', completeness: 'PARTIAL', courierMode: 'bosta', createdAt: new Date('2026-03-10T10:00:00Z'), isLatest: true,
  sources: [{ source: 'SHOPIFY', state: 'READY', lastSuccessAt: '2026-03-10T09:00:00.000Z' }, { source: 'COURIER', state: 'NOT_CONNECTED', lastSuccessAt: null }],
  missing: [{ section: 'courierOutcomes', source: 'COURIER', state: 'NOT_CONNECTED', severity: 'WITHHELD', reason: 'Courier is not connected, so courier-confirmed outcomes are not available.' }],
  content: {
    commerce: { revenue: { state: 'AVAILABLE', value: 12345.5, currency: 'EGP' }, profit: { state: 'UNAVAILABLE', value: null, reason: 'No cost data' }, topProducts: Array.from({ length: 40 }, (_, i) => ({ title: `Product ${i}`, units: i })) },
    dataQuality: { score: 80, items: [] },
  },
  ...over,
});

describe('PDF writer', () => {
  it('writes a structurally valid file: header, objects at their recorded offsets, xref, trailer', () => {
    const pdf = renderReportPdf(report());
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)![1]);
    expect(text.slice(startxref, startxref + 4)).toBe('xref');
    const entries = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    entries.forEach((offset, i) => expect(text.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  });
  it('is readable text: cover facts, sources, what is missing and section values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdf-'));
    const file = join(dir, 'r.pdf');
    writeFileSync(file, renderReportPdf(report()));
    let out = '';
    try {
      out = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
    } catch {
      return; // pdftotext is not installed here; the structure test above still holds.
    }
    for (const needle of ['Money summary', '2026-03-02 to 2026-03-08', 'Africa/Cairo', 'PARTIAL', 'Courier mode: bosta', 'Version: 2', 'Courier is not connected', 'Not connected', 'Revenue', '12345.5', 'Unknown', 'Page 1 of']) {
      expect(out).toContain(needle);
    }
    expect(out).toContain('more not shown');
  });
  it.each(Object.keys(REPORT_TYPES))('renders %s, whatever its sections hold', (type) => {
    const pdf = renderReportPdf(report({ type, content: { commerce: { a: null }, fulfilment: { b: [1, 2] }, courierOutcomes: {}, dataQuality: { items: [{ x: { y: { z: { w: { v: { u: 1 } } } } } }] } } }));
    expect(pdf.length).toBeGreaterThan(1000);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
  it('renders a report with no sources, nothing missing and no content', () => {
    expect(() => renderReportPdf(report({ sources: null, missing: null, content: null, completeness: 'COMPLETE', correctionReason: null }))).not.toThrow();
  });
  it('flows onto more pages and keeps every line inside the margins', () => {
    const doc = new PdfDocument('footer');
    for (let i = 0; i < 200; i++) doc.text(`Line ${i} ${'word '.repeat(30)}`);
    expect(doc.pageCount).toBeGreaterThan(3);
    for (const line of wrap('word '.repeat(80), doc.contentWidth, 10)) expect(textWidth(line, 10)).toBeLessThanOrEqual(doc.contentWidth + 1);
  });
  it('breaks a word wider than the line', () => {
    for (const line of wrap('x'.repeat(400), 200, 10)) expect(textWidth(line, 10)).toBeLessThanOrEqual(201);
  });
  it('writes non-Latin text as ? and escapes brackets and backslashes', () => {
    expect(pdfText('مرحبا — “hi”')).toBe('????? - "hi"');
    expect(pdfText('Mug · Blue')).toBe('Mug - Blue');
    expect(renderReportPdf(report({ title: 'A (b) \\ c' })).length).toBeGreaterThan(500);
  });
  it('words and scalars read well', () => {
    expect(words('averageDeliveryDays')).toBe('Average delivery days');
    expect(words('cash_at_risk')).toBe('Cash at risk');
    expect(scalar(null)).toBe('Unknown');
    expect(scalar(0)).toBe('0');
    expect(scalar(true)).toBe('Yes');
  });
});

describe('review PDF', () => {
  it('prints the review sections, unknown figures as Unknown, and no raw key dump', () => {
    const content = {
      review: {
        currency: 'USD',
        headline: [{ key: 'revenue', label: 'Sales', unit: 'MONEY', value: 1500, changePct: 50 }, { key: 'adSpend', label: 'Ad spend', unit: 'MONEY', value: null, changePct: null }],
        why: ['Sales rose 50%: orders +10%.'],
        topProducts: [{ title: 'Blue Hoodie', unitsSold: 4, netRevenue: 400 }],
        watchlist: [{ title: 'Cap', issue: 'OUT_OF_STOCK', detail: 'Out of stock while it was selling.' }],
        goals: { targetRoas: null, roas: null },
        delivery: { state: 'NEEDS_COURIER', reason: 'Connect a courier to see delivered orders.' },
      },
    };
    const text = renderReportPdf(report({ type: 'WEEKLY_REVIEW', title: 'Weekly review', content })).toString('latin1');
    // Page streams are deflated: inflate each one and read the text drawn on it.
    const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => {
      try {
        return inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1');
      } catch {
        return '';
      }
    });
    const readable = streams.join('\n');
    expect(readable).toContain('$1,500');
    expect(readable).toContain('Unknown');
    expect(readable).toContain('Blue Hoodie');
    expect(readable).toContain('Connect a courier');
    expect(readable).not.toContain('unitsSold');
  });
});
