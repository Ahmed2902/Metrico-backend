import { describe, expect, it } from 'vitest';

import { buildReportEmail, buildSkippedEmail, figuresOf, missingLines, words, type EmailSnapshot } from '../../../src/modules/report-schedules/schedule-email.js';

const snapshot = (over: Partial<EmailSnapshot> = {}): EmailSnapshot => ({
  title: 'Weekly business review', period: { from: '2026-03-09', to: '2026-03-15', timezone: 'Africa/Cairo' }, version: 1, completeness: 'COMPLETE', courierMode: 'bosta', missing: [],
  content: { commerce: { revenue: { state: 'AVAILABLE', value: 1234.567 }, profit: { state: 'UNAVAILABLE', value: null }, orders: 12 }, dataQuality: { score: 80 } }, ...over,
});
const base = { linkUrl: null, pdfAttached: true, unsubscribeUrl: null, openUrl: 'https://app.example/reports' };

describe('figuresOf', () => {
  it('reads value-state objects as their value or Unknown, never 0', () => {
    expect(figuresOf({ revenue: { state: 'AVAILABLE', value: 1234.567 }, profit: { state: 'UNAVAILABLE', value: null }, refusal: { state: 'DATA_NOT_SYNCED' } })).toEqual([
      { label: 'Revenue', value: '1234.57' }, { label: 'Profit', value: 'Unknown' }, { label: 'Refusal', value: 'Unknown' },
    ]);
  });
  it('caps a section and skips links and ids', () => {
    const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i]));
    expect(figuresOf({ ...many, links: [{ id: 'x' }], id: 'secret' })).toHaveLength(8);
    expect(JSON.stringify(figuresOf({ links: [{ id: 'x' }], id: 'secret', n: 1 }))).not.toContain('secret');
  });
  it('words reads well', () => expect(words('averageDeliveryDays')).toBe('Average delivery days'));
});

describe('buildReportEmail', () => {
  it('a complete report has no partial line', () => {
    const mail = buildReportEmail({ ...base, snapshot: snapshot() });
    expect(mail.subject).toBe('Weekly business review, 2026-03-09 to 2026-03-15');
    expect(mail.text).not.toContain('PARTIAL');
    expect(mail.text).toContain('Revenue: 1234.57');
    expect(mail.text).toContain('Profit: Unknown');
    expect(mail.text).toContain('attached as a PDF');
  });
  it('a partial report says so in the subject and the first lines, with what is missing', () => {
    const mail = buildReportEmail({ ...base, snapshot: snapshot({ completeness: 'PARTIAL', missing: [{ section: 'courierOutcomes', severity: 'WITHHELD', reason: 'Courier is not connected.' }] }) });
    expect(mail.subject.startsWith('Partial: ')).toBe(true);
    expect(mail.text.split('\n').slice(0, 4).join('\n')).toContain('PARTIAL REPORT. Missing: Courier outcomes: Courier is not connected.');
    expect(mail.html).toContain('Partial report.');
    expect(missingLines(snapshot({ missing: [{ section: 'dataQuality', reason: 'x' }] }))).toEqual(['Data quality: x']);
  });
  it('shows an unsubscribe link only when given one, and a public link for the link format', () => {
    expect(buildReportEmail({ ...base, snapshot: snapshot() }).html).not.toContain('Unsubscribe');
    const external = buildReportEmail({ ...base, snapshot: snapshot(), unsubscribeUrl: 'https://app.example/unsubscribe/reports/t', linkUrl: 'https://app.example/shared/reports/abc', pdfAttached: false });
    expect(external.html).toContain('Unsubscribe');
    expect(external.text).toContain('Stop receiving this report: https://app.example/unsubscribe/reports/t');
    expect(external.text).toContain('link valid for 30 days): https://app.example/shared/reports/abc');
    expect(external.text).not.toContain('attached as a PDF');
  });
  it('escapes HTML in titles and reasons', () => {
    const mail = buildReportEmail({ ...base, snapshot: snapshot({ title: '<script>x</script>', completeness: 'PARTIAL', missing: [{ section: 'a', reason: '<b>bad</b>' }] }) });
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).not.toContain('<b>bad</b>');
  });
  it('the skipped email lists the reasons', () => {
    const mail = buildSkippedEmail({ title: 'Money summary', period: { from: '2026-03-02', to: '2026-03-08' }, reasons: ['Shopify is not connected.'], openUrl: 'https://app.example/x' });
    expect(mail.subject).toContain('skipped');
    expect(mail.text).toContain('Shopify is not connected.');
  });
});
