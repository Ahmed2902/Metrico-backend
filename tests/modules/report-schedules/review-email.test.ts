import { describe, expect, it } from 'vitest';

import { buildReportEmail } from '../../../src/modules/report-schedules/schedule-email.js';
import { changeText, changeTone } from '../../../src/modules/report-schedules/review-email.js';

const review = {
  period: { from: '2026-12-13', to: '2026-12-19', days: 7, frequency: 'WEEKLY' },
  currency: 'USD',
  headline: [
    { key: 'revenue', label: 'Sales', unit: 'MONEY', value: 1500, previous: 1000, changePct: 50, goodWhen: 'UP', state: 'KNOWN' },
    { key: 'refunds', label: 'Refunds', unit: 'MONEY', value: 90, previous: 50, changePct: 80, goodWhen: 'DOWN', state: 'KNOWN' },
    { key: 'adSpend', label: 'Ad spend', unit: 'MONEY', value: null, previous: null, changePct: null, goodWhen: 'DOWN', state: 'UNKNOWN' },
  ],
  topProducts: [{ title: 'Blue <Hoodie>', unitsSold: 4, netRevenue: 400, marginPct: 30, changePct: 5 }],
  watchlist: [{ title: 'Cap', issue: 'OUT_OF_STOCK', detail: 'Out of stock while it was selling.' }],
  goals: { targetRoas: null, roas: null, roasMet: null, monthlyRevenueTarget: null, revenueShareOfMonthlyTargetPct: null, revenueTargetNote: 'x' },
  delivery: { state: 'NEEDS_COURIER', reason: 'Connect a courier to see delivered orders, refusals and courier costs.' },
};
const snapshot = (completeness = 'COMPLETE') => ({ title: 'Weekly review', period: { from: '2026-12-13', to: '2026-12-19', timezone: 'America/New_York' }, version: 1, completeness, courierMode: 'none', missing: [], content: { review } });
const input = (completeness?: string) => ({ snapshot: snapshot(completeness), linkUrl: 'https://app.example/r/abc', pdfAttached: false, unsubscribeUrl: null, openUrl: 'https://app.example/reports' });

describe('weekly and monthly review email', () => {
  it('shows figures with their change, Unknown for a missing figure, and never 0 for it', () => {
    const mail = buildReportEmail(input());
    expect(mail.subject).toBe('Weekly review, 2026-12-13 to 2026-12-19');
    expect(mail.text).toContain('Sales: $1,500 (+50%)');
    expect(mail.text).toContain('Ad spend: Unknown (no comparison)');
    expect(mail.text).not.toContain('Ad spend: $0');
    expect(mail.text).toContain('Connect a courier');
    expect(mail.text).toContain('No target return on ad spend is set');
  });

  it('escapes product names in the HTML and colours a rise in refunds as bad', () => {
    const mail = buildReportEmail(input());
    expect(mail.html).toContain('Blue &lt;Hoodie&gt;');
    expect(mail.html).not.toContain('Blue <Hoodie>');
    expect(mail.html).toContain('Out of stock');
    expect(changeTone(80, 'DOWN')).toBe('bad');
    expect(changeTone(50, 'UP')).toBe('good');
    expect(changeTone(null, 'UP')).toBe('flat');
    expect(changeText(-3)).toBe('-3%');
  });

  it('says it is partial in the first lines', () => {
    const mail = buildReportEmail(input('PARTIAL'));
    expect(mail.subject.startsWith('Partial:')).toBe(true);
    expect(mail.text.split('\n').slice(0, 4).join(' ')).toContain('PARTIAL REPORT');
  });
});
