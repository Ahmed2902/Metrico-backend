import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import '../../../src/demo-dataset-steps.js';
import { DEMO_PEOPLE } from '../../../src/demo-records.js';
import { demoContext } from '../../../src/lib/data-mode.js';
import { prisma } from '../../../src/lib/prisma.js';
import { addDateDays, storeDate } from '../../../src/lib/store-dates.js';
import { errorHandler } from '../../../src/middleware/error-handler.js';
import { bostaHistoryImportService } from '../../../src/modules/bosta/index.js';
import { AUDIT_ACTIONS, AUDIT_CATEGORIES, redactMetadata } from '../../../src/modules/audit/index.js';
import { auditRouter } from '../../../src/modules/audit/audit.routes.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
import { STRIDE_PLAN_CATALOG } from '../../../src/modules/billing/billing.catalog.js';
import { billingService } from '../../../src/modules/billing/billing.service.js';
import { urgentAlertsRouter } from '../../../src/modules/business-alerts/urgent-alerts.routes.js';
import { priceChangesQuerySchema, priceChangesService } from '../../../src/modules/business-performance/price-changes.service.js';
import type { DemoScenario } from '../../../src/modules/demo/demo.courier.js';
import { demoId } from '../../../src/modules/demo/demo.fixture.js';
import { rejectDemoMutations } from '../../../src/modules/demo/demo.middleware.js';
import * as demoService from '../../../src/modules/demo/demo.service.js';
import { memoryRouter } from '../../../src/modules/memory/index.js';
import { looksSensitive } from '../../../src/modules/memory/memory.schema.js';
import { lostStuckService } from '../../../src/modules/shipments/lost-stuck.service.js';
import { syncHealthRouter } from '../../../src/modules/sync-health/sync-health.routes.js';

// Memory, the history, the alerts, the state of the connections and the parcels that went wrong: what the Memory page, Settings and
// Connections show in the demo.
const storeId = demoId('records-store');
const now = new Date();
const today = storeDate(now, 'Africa/Cairo');
const SCENARIOS: DemoScenario[] = ['no-courier', 'courier'];
const datasets = {} as Record<DemoScenario, Awaited<ReturnType<typeof demoService.createDemoDataset>>>;

const mockBilling = () => {
  const billing = { effectivePlan: 'PRO', accessActive: true, entitlements: STRIDE_PLAN_CATALOG.PRO, essentialsAdProvider: 'TIKTOK' };
  vi.spyOn(billingService, 'requireActive').mockResolvedValue(billing as never);
  vi.spyOn(billingService, 'requireAdProviderReadOnly').mockResolvedValue(billing as never);
};

beforeAll(async () => {
  mockBilling();
  for (const scenario of SCENARIOS)
    datasets[scenario] = await demoService.createDemoDataset(
      {
        store: { id: storeId, name: 'Records Store', shopifyShopId: '789', myshopifyDomain: 'metrico-records.myshopify.com', currencyCode: 'USD', ianaTimezone: 'Africa/Cairo' },
        products: Array.from({ length: 5 }, (_, i) => ({
          id: demoId(`records-product:${i}`), shopifyProductId: `gid://shopify/Product/${500 + i}`, title: `Product ${i + 1}`, handle: `product-${i}`,
          variants: [{ id: demoId(`records-variant:${i}`), shopifyVariantId: `gid://shopify/ProductVariant/${600 + i}`, title: 'Default', price: 49 + i * 10, sku: `R-${i}` }],
        })),
      },
      now,
      scenario,
    );
}, 300_000);
afterAll(async () => {
  for (const scenario of SCENARIOS) await datasets[scenario]?.close();
});

let role: 'OWNER' | 'VIEWER' = 'OWNER';
beforeEach(() => {
  role = 'OWNER';
  mockBilling();
  vi.spyOn(demoService, 'acquireDemoDataset').mockImplementation((async (_store: string, scenario: DemoScenario) => ({ client: datasets[scenario].client, release: () => undefined })) as never);
});

const app = express();
app.use((req, _res, next) => {
  req.context = { requestId: 'records-test' } as never;
  next();
});
app.use(rejectDemoMutations);
app.use('/v1/stores/:storeId/memory', memoryRouter);
app.use('/v1/stores/:storeId/audit', auditRouter);
app.use('/v1/stores/:storeId/urgent-alerts', urgentAlertsRouter);
app.use('/v1/stores/:storeId/sync-health', syncHealthRouter);
app.use(errorHandler);
const headers = async (scenario: DemoScenario) => ({ Authorization: `Bearer ${await issueAccessToken(demoId('records-user'), [{ storeId, role }])}`, 'X-Metrico-Data-Mode': 'demo', 'X-Metrico-Demo-Scenario': scenario });
const read = async (scenario: DemoScenario, path: string, status = 200): Promise<{ body: any; headers: Record<string, string> }> => {
  const response = await request(app).get(`/v1/stores/${storeId}${path}`).set(await headers(scenario));
  expect(response.status, `${path} ${JSON.stringify(response.body).slice(0, 300)}`).toBe(status);
  return response;
};
const inDemo = <T>(scenario: DemoScenario, work: () => Promise<T>) => demoContext.run({ client: datasets[scenario].client }, work);

describe.each(SCENARIOS)('the records of the %s demo store', (scenario) => {
  it('keeps notes of every kind about products and campaigns of the demo itself', async () => {
    const { body, headers: sent } = await read(scenario, '/memory?includeArchived=true');
    expect(sent['x-metrico-data-mode']).toBe('demo');
    expect(new Set(body.items.map((m: any) => m.kind))).toEqual(new Set(['FACT', 'PREFERENCE', 'DECISION', 'OUTCOME', 'NOTE']));
    expect(new Set(body.items.map((m: any) => m.source))).toEqual(new Set(['USER', 'AI']));
    expect(body.items.filter((m: any) => m.archived)).toHaveLength(1);
    for (const m of body.items) {
      expect(looksSensitive(m.title, m.body, m.related?.label), m.title).toBe(false);
      expect(m.title.length).toBeLessThanOrEqual(120);
      expect(Date.parse(m.createdAt)).toBeLessThanOrEqual(now.getTime());
      if (!m.related) continue;
      const found = await inDemo(scenario, () => (m.related.type === 'PRODUCT'
        ? prisma.product.findMany({ where: { variants: { some: { OR: [{ id: m.related.id }, { productId: m.related.id }] } } }, select: { title: true } })
        : prisma.advertisingCampaign.findMany({ where: { id: m.related.id }, select: { name: true } })) as Promise<Array<{ title?: string; name?: string }>>);
      expect(m.related.label).toContain(found[0]!.title ?? found[0]!.name);
    }
    // One decision whose result is due and one that is still to come.
    const decisions = body.items.filter((m: any) => m.kind === 'DECISION');
    expect(decisions.some((m: any) => m.followUpOn === addDateDays(today, -3))).toBe(true);
    expect(decisions.some((m: any) => m.followUpOn > today)).toBe(true);
    const active = await read(scenario, '/memory');
    expect(active.body.total).toBe(body.total - 1);
    expect((await read(scenario, '/memory?kind=OUTCOME')).body.total).toBe(2);
  });

  it('says the same about the two price changes as the page that measures them', async () => {
    const { body } = await read(scenario, '/memory?kind=DECISION');
    const about = (words: string) => body.items.find((m: any) => m.title.startsWith(words)).related;
    const measured = JSON.stringify(await inDemo(scenario, () => priceChangesService.read(storeId, priceChangesQuerySchema.parse({}))));
    const items = (JSON.parse(measured).items ?? []) as Array<{ productId?: string; product?: { id: string }; oldPrice?: number; newPrice?: number; from?: number; to?: number }>;
    expect(measured).toContain(about('Raised the price').id);
    expect(measured).toContain(about('Lowered the price').id);
    expect(items.length).toBeGreaterThan(1);
  });

  it('has a history in the words of the audit catalogue', async () => {
    const seen: any[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const { body } = await read(scenario, `/audit?limit=20${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...body.items);
      cursor = body.nextCursor;
    }
    expect(seen.length).toBeGreaterThan(25);
    expect(new Set(seen.map((e) => e.id)).size).toBe(seen.length);
    const dates = seen.map((e) => e.at);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(dates[0]! <= now.toISOString()).toBe(true);
    for (const e of seen) {
      expect(AUDIT_ACTIONS[e.action as keyof typeof AUDIT_ACTIONS]?.category, e.action).toBe(e.category);
      expect(e.metadata).toEqual(redactMetadata(e.metadata));
      expect(e.summary).not.toMatch(/undefined|a new role|a data source/);
    }
    // A parcel is only linked by hand when there is a courier; every other filter finds something.
    const missing = AUDIT_CATEGORIES.filter((c) => !seen.some((e) => e.category === c));
    expect(missing).toEqual(scenario === 'courier' ? [] : ['SHIPMENTS']);
    expect(seen.some((e) => e.summary === 'Connected Bosta')).toBe(scenario === 'courier');
    expect(new Set(seen.map((e) => e.actor.label))).toEqual(new Set([DEMO_PEOPLE.owner.label, DEMO_PEOPLE.admin.label, null]));
    const admin = await read(scenario, `/audit?actor=${DEMO_PEOPLE.admin.id}`);
    expect(admin.body.items.length).toBeGreaterThan(3);
    await read(scenario, '/audit/catalogue');
    // The month closed, opened again and closed once more, as on the Profit and loss page.
    const closings = seen.filter((e) => e.action === 'cost.month_closing_changed').map((e) => e.summary.split(' ')[0]);
    expect(closings).toEqual(['Closed', 'Opened', 'Closed']);
    role = 'VIEWER';
    await read(scenario, '/audit', 403);
  });

  it('shows alerts that were sent, one that waits and one that came too late', async () => {
    const { body } = await read(scenario, '/urgent-alerts');
    expect(body).toMatchObject({ enabled: true, recentRestricted: false, settings: { adsNoOrders: true, quietFromHour: 22, quietToHour: 9 } });
    expect(new Set(body.recent.map((a: any) => a.status))).toEqual(new Set(['SENT', 'PENDING', 'EXPIRED']));
    expect(new Set(body.recent.map((a: any) => a.type))).toEqual(new Set(['SPEND_NO_ORDERS', 'AD_FUNDS', ...(scenario === 'courier' ? ['REFUSALS'] : [])]));
    expect(body.recent.find((a: any) => a.type === 'AD_FUNDS').headline).toBe('TikTok ads account has less than a day of ad spend left');
    for (const a of body.recent) {
      expect(a.sentAt === null).toBe(a.status !== 'SENT');
      expect(`${a.headline} ${a.detail}`).not.toMatch(/undefined|NaN|null/);
    }
    role = 'VIEWER';
    const viewer = await read(scenario, '/urgent-alerts');
    expect(viewer.body.recent.every((a: any) => a.type === 'REFUSALS')).toBe(true);
    await read(scenario, '/memory', 403);
  });

  it('says when each connection of the demo store was read last, and refuses every change', async () => {
    const { body } = await read(scenario, '/sync-health');
    expect(body.integrations.map((i: any) => [i.provider, i.freshness, i.alerts])).toEqual(['SHOPIFY', 'META', 'TIKTOK', 'GOOGLE_ADS'].map((p) => [p, 'FRESH', []]));
    const post = async (method: 'post' | 'put' | 'delete', path: string) => request(app)[method](`/v1/stores/${storeId}${path}`).set(await headers(scenario)).send({});
    for (const response of [await post('post', '/memory'), await post('delete', `/memory/${storeId}`), await post('put', '/urgent-alerts/settings')]) {
      expect(response.status).toBe(409);
      expect(response.body.error?.code ?? response.body.code).toBe('DEMO_READ_ONLY');
    }
  });

  it('was connected to its courier and payment company before what they brought in', async () => {
    const [bosta, gateway, payment, parcels] = await inDemo(scenario, () => Promise.all([
      bostaHistoryImportService.progress(storeId),
      prisma.paymentGatewayConnection.findFirstOrThrow({ where: { storeId } }),
      prisma.paymentGatewayTransaction.findFirstOrThrow({ where: { storeId }, orderBy: { occurredAt: 'asc' } }),
      prisma.courierShipment.findMany({ where: { storeId }, select: { providerCreatedAt: true } }),
    ]));
    expect(gateway.createdAt.getTime()).toBeLessThan(payment.occurredAt.getTime());
    if (scenario === 'no-courier') return void expect(bosta).toBeNull();
    expect(bosta).toMatchObject({ kind: 'HISTORY', status: 'COMPLETED' });
    expect(bosta!.imported).toBeGreaterThan(10);
    expect(bosta!.imported).toBe(parcels.filter((p) => p.providerCreatedAt!.toISOString() < bosta!.startedAt).length);
  });

  it('has one lost, one damaged and one stuck parcel with a courier', async () => {
    const list = await inDemo(scenario, () => lostStuckService.read(storeId));
    if (scenario === 'no-courier') return void expect(list).toMatchObject({ courierConnected: false, total: 0 });
    expect(list.items.map((i) => [i.kind, i.status, i.courierStatus]).sort()).toEqual([['LOST_OR_DAMAGED', 'EXCEPTION', 'Damaged'], ['LOST_OR_DAMAGED', 'EXCEPTION', 'Lost'], ['STUCK', 'IN_TRANSIT', 'In transit']]);
    // Paid by card: nothing to collect, so only the goods are at stake.
    const damaged = list.items.find((i) => i.courierStatus === 'Damaged')!;
    expect(damaged.codAmount).toBe(0);
    expect(damaged.amountAtStake).toBe(damaged.productCost);
    for (const i of list.items) {
      expect(i.productCost).toBeGreaterThan(0);
      if (i !== damaged) expect(i.codAmount).toBeGreaterThan(0);
    }
  });
});
