import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import '../../../src/demo-dataset-steps.js';
import { errorHandler } from '../../../src/middleware/error-handler.js';
import { demoContext } from '../../../src/lib/data-mode.js';
import { STRIDE_PLAN_CATALOG } from '../../../src/modules/billing/billing.catalog.js';
import { billingService } from '../../../src/modules/billing/billing.service.js';
import { advisorFeedRouter } from '../../../src/modules/business-knowledge/index.js';
import { rejectDemoMutations } from '../../../src/modules/demo/demo.middleware.js';
import { demoId } from '../../../src/modules/demo/demo.fixture.js';
import * as demoService from '../../../src/modules/demo/demo.service.js';
import { findingsService } from '../../../src/modules/intelligence/index.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

// The demo store tells one story on purpose (docs/DEMO_DATA_MODE.md). This boots it and checks that each part of the story
// produces the decision it was built for, so a change to a rule or to the fixture cannot quietly break the demo.
const storeId = demoId('decision-store');
const now = new Date();
let dataset: Awaited<ReturnType<typeof demoService.createDemoDataset>>;

const mockBilling = () => {
  // Billing always reads the merchant's real subscription; the test store has none.
  const billing = { effectivePlan: 'PRO', accessActive: true, entitlements: STRIDE_PLAN_CATALOG.PRO, essentialsAdProvider: 'TIKTOK' };
  vi.spyOn(billingService, 'requireActive').mockResolvedValue(billing as never);
  vi.spyOn(billingService, 'requireAdProviderReadOnly').mockResolvedValue(billing as never);
};
beforeEach(mockBilling);

beforeAll(async () => {
  mockBilling();
  dataset = await demoService.createDemoDataset(
    {
      store: { id: storeId, name: 'Decision Store', shopifyShopId: '456', myshopifyDomain: 'metrico-decisions.myshopify.com', currencyCode: 'USD', ianaTimezone: 'Africa/Cairo' },
      products: Array.from({ length: 5 }, (_, i) => ({
        id: demoId(`decision-product:${i}`),
        shopifyProductId: `gid://shopify/Product/${500 + i}`,
        title: `Product ${i + 1}`,
        handle: `product-${i}`,
        variants: [{ id: demoId(`decision-variant:${i}`), shopifyVariantId: `gid://shopify/ProductVariant/${600 + i}`, title: 'Default', price: 49 + i * 10, sku: `D-${i}` }],
      })),
    },
    now,
  );
}, 180_000);
afterAll(async () => {
  await dataset?.close();
});

const inDemo = <T>(work: () => Promise<T>) => demoContext.run({ client: dataset.client }, work);
type Stored = Awaited<ReturnType<typeof findingsService.list>>[number];
const active = () => inDemo(() => findingsService.list(storeId, { status: 'ACTIVE' }));
const decisionFor = (findings: Stored[], ruleId: string, targetName: string) =>
  findings.find((f) => f.ruleId === ruleId && f.decision?.target?.name === targetName);

describe('the demo store tells the decision story', () => {
  it('cuts the campaign that is below break-even, and only that way', async () => {
    const findings = await active();
    const cut = decisionFor(findings, 'ads_below_break_even', 'Demo · Retargeting · Creative fatigue');
    expect(cut?.decision?.action).toBe('CUT');
    expect(cut?.decision?.moneyAtStake?.state).not.toBe('UNKNOWN');
  });

  it('scales the campaign with headroom', async () => {
    const scale = decisionFor(await active(), 'ads_headroom_above_break_even', 'Demo · Prospecting · Best sellers');
    expect(scale?.decision?.action).toBe('SCALE');
  });

  it('asks for costs on the campaign whose product has none, instead of guessing', async () => {
    const fill = decisionFor(await active(), 'ads_fill_costs_to_unlock', 'Demo · Catalog · Costs missing');
    expect(fill?.decision?.action).toBe('FILL_COSTS');
    expect(fill?.decision?.moneyAtStake?.state).toBe('UNKNOWN');
  });

  it('flags spend with no purchases once, without also calling it below break-even', async () => {
    const findings = await active();
    const none = decisionFor(findings, 'ads_spend_without_purchases', 'Demo · Prospecting · No purchases');
    expect(none?.decision?.action).toBe('CUT');
    expect(findings.filter((f) => f.ruleId === 'ads_below_break_even' && f.decision?.target?.name === 'Demo · Prospecting · No purchases')).toEqual([]);
  });

  it('does not scale or cut the campaign that sits between break-even and headroom', async () => {
    const lowStock = (await active()).filter((f) => f.ruleId.startsWith('ads_') && f.decision?.target?.name === 'Demo · Catalog · Low stock');
    expect(lowStock).toEqual([]);
  });

  it('shows low stock under a running ad as a restock decision', async () => {
    const restock = (await active()).find((f) => f.decision?.action === 'RESTOCK');
    expect(restock?.decision?.target?.name).toBe('Product 3');
  });

  it('keeps every one of these decisions when a courier is connected', async () => {
    await inDemo(() =>
      dataset.client.courierConnection.create({ data: { storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'DEMO_NO_CREDENTIALS' } }),
    );
    await inDemo(() => findingsService.generateOnce(storeId, now));
    const findings = await active();
    expect(decisionFor(findings, 'ads_below_break_even', 'Demo · Retargeting · Creative fatigue')?.decision?.action).toBe('CUT');
    expect(decisionFor(findings, 'ads_headroom_above_break_even', 'Demo · Prospecting · Best sellers')?.decision?.action).toBe('SCALE');
    expect(decisionFor(findings, 'ads_fill_costs_to_unlock', 'Demo · Catalog · Costs missing')?.decision?.action).toBe('FILL_COSTS');
    await inDemo(() => dataset.client.courierConnection.deleteMany({ where: { storeId } }));
    await inDemo(() => findingsService.generateOnce(storeId, now));
  });
});

describe('the demo store serves the top recommendations over HTTP', () => {
  async function appFor(role: 'OWNER' | 'VIEWER') {
    vi.spyOn(demoService, 'acquireDemoDataset').mockResolvedValue({ client: dataset.client, release() {} });
    const token = await issueAccessToken(demoId(`user:${role}`), [{ storeId, role }]);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.context = {};
      next();
    });
    app.use(rejectDemoMutations);
    app.use('/v1/stores/:storeId/findings', advisorFeedRouter);
    app.use(errorHandler);
    return { app, token };
  }
  const get = async (role: 'OWNER' | 'VIEWER', path: string) => {
    const { app, token } = await appFor(role);
    return request(app).get(`/v1/stores/${storeId}/findings${path}`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo');
  };

  it('returns at most five, each with a decision, labelled as demo, with no request for another run', async () => {
    const response = await get('OWNER', '/top');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.dataMode).toMatchObject({ mode: 'DEMO', simulated: true, readOnly: true });
    const items = response.body.items as Array<{ rank: number; finding: { ruleId: string; decision: { action: string } | null; outcome: unknown } }>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(5);
    expect(items.every((item) => item.finding.decision !== null)).toBe(true);
    expect(items.every((item) => 'outcome' in item.finding)).toBe(true);
    expect(response.body.generation.lastSucceededAt).not.toBeNull();
    const actions = items.map((item) => item.finding.decision!.action);
    expect(actions).toContain('CUT');
  });

  it('serves the whole feed and one finding in demo mode', async () => {
    const feed = await get('OWNER', '/');
    expect(feed.status, JSON.stringify(feed.body)).toBe(200);
    const first = (feed.body.items as Array<{ id: string }>)[0]!;
    const detail = await get('OWNER', `/${first.id}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
  });

  it('shows a viewer none of the ad or money decisions', async () => {
    const response = await get('VIEWER', '/top');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const rules = (response.body.items as Array<{ finding: { ruleId: string } }>).map((item) => item.finding.ruleId);
    expect(rules.filter((rule) => rule.startsWith('ads_') || rule.startsWith('money_') || rule.startsWith('margin_'))).toEqual([]);
  });

  it('keeps the demo read-only', async () => {
    const { app, token } = await appFor('OWNER');
    const response = await request(app).post(`/v1/stores/${storeId}/findings/anything/status`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo').send({ status: 'DONE' });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('DEMO_READ_ONLY');
  });
});
