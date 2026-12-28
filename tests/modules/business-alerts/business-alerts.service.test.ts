import { describe, expect, it, vi } from 'vitest';

const reads = vi.hoisted(() => ({ overview: vi.fn(), products: vi.fn(), brain: vi.fn() }));
vi.mock('../../../src/modules/analytics/index.js', () => ({ analyticsWorkspace: { overview: reads.overview }, productLeaderboardService: { read: reads.products } }));
vi.mock('../../../src/modules/business-knowledge/index.js', () => ({ brainService: { read: reads.brain } }));

import { buildBusinessAlertEmail } from '../../../src/modules/business-alerts/business-alerts.email.js';
import { buildMetric } from '../../../src/modules/analytics-core/index.js';
import { BusinessAlertsService, readInput, weekKey } from '../../../src/modules/business-alerts/business-alerts.service.js';
import { evaluateBusinessAlerts, type BusinessAlertInput } from '../../../src/modules/business-alerts/business-alert-rules.js';

const input: BusinessAlertInput = { currency: 'USD', orders: { value: 20, previous: 20, changePct: 0 }, adSpend: { value: 10 }, blendedRoas: { value: 3 }, targetRoas: 2, products: [{ title: 'Cap', advice: 'RESTOCK' }] };

function setup(over: { enabled?: boolean; recipients?: string[]; sendFails?: boolean } = {}) {
  const claimed = new Set<string>();
  const sent: Array<{ to: string; alerts: string[] }> = [];
  const repository = {
    storeBatch: vi.fn(async (after: string | null) => (after ? [] : [{ id: 's1', name: 'Shop', myshopifyDomain: 'shop.myshopify.com' }])),
    claim: vi.fn(async (_s: string, day: string, keys: Array<{ provider: string; condition: string }>) => keys.filter((k) => !claimed.has(`${day}|${k.condition}`) && claimed.add(`${day}|${k.condition}`))),
    release: vi.fn(async (_s: string, day: string, keys: Array<{ condition: string }>) => keys.forEach((k) => claimed.delete(`${day}|${k.condition}`))),
    recipients: vi.fn(async () => (over.recipients ?? ['owner@example.com']).map((email, i) => ({ userId: `u${i}`, name: null, email }))),
  };
  const service = new BusinessAlertsService(
    repository as never,
    async (mail) => {
      if (over.sendFails) throw new Error('mail down');
      sent.push({ to: mail.to, alerts: mail.alerts.map((a) => a.condition) });
    },
    async () => over.enabled ?? true,
    async () => input,
  );
  return { service, sent, repository };
}

describe('business alerts service', () => {
  it('sends nothing for a store that has not turned alerts on', async () => {
    const { service, sent } = setup({ enabled: false });
    expect(await service.processDaily(new Date('2026-12-22T04:00:00Z'))).toMatchObject({ stores: 1, enabledStores: 0, emailsSent: 0 });
    expect(sent).toEqual([]);
  });

  it('emails each owner once, and not again in the same week', async () => {
    const { service, sent } = setup({ recipients: ['a@example.com', 'b@example.com'] });
    const first = await service.processDaily(new Date('2026-12-22T04:00:00Z'));
    expect(first).toMatchObject({ alertedStores: 1, alerts: 1, emailsSent: 2 });
    expect(sent.map((s) => s.to)).toEqual(['a@example.com', 'b@example.com']);
    expect((await service.processDaily(new Date('2026-12-23T04:00:00Z'))).emailsSent).toBe(0);
    expect((await service.processDaily(new Date('2026-12-29T04:00:00Z'))).emailsSent).toBe(2);
  });

  it('takes the notice back when nobody could be emailed, so the next run tries again', async () => {
    const { service, repository } = setup({ sendFails: true });
    const run = await service.processDaily(new Date('2026-12-22T04:00:00Z'));
    expect(run).toMatchObject({ emailsSent: 0, emailsFailed: 1, alertedStores: 0 });
    expect(repository.release).toHaveBeenCalled();
  });

  it('reads the overview as it really answers, so a fall in orders and a low return are noticed', async () => {
    reads.overview.mockResolvedValue({ currency: 'EGP', metrics: { orders: buildMetric({ value: 12, previous: 40, goodWhen: 'up' }), adSpend: buildMetric({ value: 5000, goodWhen: 'down' }), blendedRoas: buildMetric({ value: 0.8, goodWhen: 'up' }) } });
    reads.products.mockResolvedValue({ items: [{ product: { title: 'Cap' }, advice: null }] });
    reads.brain.mockResolvedValue({ sections: { GOALS: { value: { targetRoas: 3 } } } });
    const read = await readInput('s1');
    expect(read.orders).toEqual({ value: 12, previous: 40, changePct: -70 });
    expect(evaluateBusinessAlerts(read).map((a) => a.condition)).toEqual(['SALES_DROP', 'ROAS_BELOW_TARGET']);
    // Unknown stays unknown: no alert is made from it.
    reads.overview.mockResolvedValue({ currency: 'EGP', metrics: { orders: buildMetric({ value: null, previous: 40, goodWhen: 'up' }), adSpend: buildMetric({ value: null, goodWhen: 'down' }), blendedRoas: buildMetric({ value: null, goodWhen: 'up' }) } });
    expect(evaluateBusinessAlerts(await readInput('s1'))).toEqual([]);
  });

  it('names weeks the ISO way', () => {
    expect(weekKey(new Date('2026-12-21T00:00:00Z'))).toBe('2026-W52');
    expect(weekKey(new Date('2027-01-03T00:00:00Z'))).toBe('2026-W53');
  });

  it('writes a plain email with the products listed', () => {
    const mail = buildBusinessAlertEmail({ storeName: 'Shop <b>', openUrl: 'https://app.example', alerts: [{ condition: 'OUT_OF_STOCK', headline: '1 product is out', detail: 'Lost sales.', items: ['Cap'] }] });
    expect(mail.subject).toBe('Metrico: 1 thing to look at in Shop <b>');
    expect(mail.html).toContain('Shop &lt;b&gt;');
    expect(mail.text).toContain('Cap');
  });
});
