import { readFileSync, readdirSync } from 'node:fs';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../../src/generated/prisma/client.js';
import { restrictMoneyResponse } from '../../../src/middleware/money-access.middleware.js';
import { McpProtocolService, MONEY_ONLY_TOOLS } from '../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { isMoneyFinding, isMoneyKey, scrubMoney } from '../../../src/modules/stores/money-access.js';
import { MCP_TOOLS } from '../../../src/modules/mcp/tools/mcp-tools.js';
import { ADVISOR_MCP_TOOLS } from '../../../src/modules/mcp/tools/advisor-mcp-tools.js';
import { MEMORY_MCP_TOOLS } from '../../../src/modules/mcp/tools/memory-mcp-tools.js';

describe('which field names say money', () => {
  it.each(['revenue', 'netProductRevenue', 'grossSales', 'profit', 'netProfit', 'contributionAfterAds', 'adSpend', 'metaSpend', 'spendShare', 'roas', 'providerRoas', 'cpa', 'cogs', 'unitCost', 'costCoverage', 'shippingCost', 'paymentFees', 'codFee', 'codAmount', 'price', 'compareAtPrice', 'amount', 'budgetRemainingMinor', 'refunds', 'refundedUnits', 'discounts', 'tax', 'valuation', 'aov', 'ltv', 'revenue_per_customer', 'impact', 'targetMarginPercent', 'monthlyRevenueTarget', 'originalTotal', 'netTotal', 'netDiscount', 'netRevenueKnownSubtotal', 'subtotal', 'orderValue', 'netOrderValue', 'averageOrderValue', 'purchaseValue', 'conversionValue', 'stockValue', 'shareOfValue', 'linkedOrderTotal', 'cashAtRisk', 'returnLoss', 'breakEven', 'gross', 'net'])('%s is money', (key) => {
    expect(isMoneyKey(key)).toBe(true);
  });
  it.each(['orders', 'orderCount', 'units', 'sessions', 'status', 'name', 'title', 'currencyCode', 'countryCode', 'reasonCode', 'errorCode', 'code', 'productId', 'sku', 'deliveredRate', 'conversionRate', 'repeatRate', 'lastSyncedAt', 'confidence', 'subject', 'why', 'severity', 'courierMode', 'value', 'values', 'knownValue', 'previousValue', 'cookieValue', 'total', 'totalOrders', 'netUnits', 'totalInventory', 'currentSubtotalLineItemsQuantity'])('%s is not money', (key) => {
    expect(isMoneyKey(key)).toBe(false);
  });
});

describe('scrubbing an answer for someone who may not see money', () => {
  it('hides a change in sales and its causes, whose names do not say money, and keeps the units', () => {
    const product = { id: 'p', title: 'Mug', current: { units: 8, orders: 7, net: 400 }, comparison: { units: 10, orders: 9, net: 512.5 }, change: -112.5, quantityEffect: -98.4, priceMixEffect: -14.1 };
    expect(scrubMoney({ products: [product] })).toEqual({
      products: [{ id: 'p', title: 'Mug', current: { units: 8, orders: 7, net: null }, comparison: { units: 10, orders: 9, net: null }, change: null, quantityEffect: null, priceMixEffect: null }],
    });
    expect(scrubMoney({ orders: { current: 8, previous: 10, change: -2 }, expectedEffect: 'More gifts' })).toEqual({ orders: { current: 8, previous: 10, change: -2 }, expectedEffect: 'More gifts' });
  });

  it('leaves out commerce findings about sales, refunds and discounts, and keeps the ones about stock', () => {
    const finding = (category: string) => ({ key: category, category, title: 'Mug', evidence: { current: 400, previous: 512.5, currentRate: 0.2, previousRate: 0.1 } });
    const kept = scrubMoney({ findings: ['SALES', 'REFUNDS', 'DISCOUNTS', 'INVENTORY', 'AVAILABILITY', 'BUNDLES'].map(finding) }) as { findings: Array<{ key: string }> };
    expect(kept.findings.map((row) => row.key)).toEqual(['INVENTORY', 'AVAILABILITY', 'BUNDLES']);
  });

  it('turns money fields into null, never 0, and keeps counts, names, statuses and currency codes', () => {
    const scrubbed = scrubMoney({
      store: { name: 'Cairo', currencyCode: 'EGP' },
      orders: 40,
      revenue: { state: 'KNOWN', value: 1200 },
      profit: 300,
      products: [{ name: 'Mug', units: 8, revenue: 400, unitCost: 20, stock: 5, reasonCode: 'OK' }],
    });
    expect(scrubbed).toEqual({
      store: { name: 'Cairo', currencyCode: 'EGP' },
      orders: 40,
      revenue: null,
      profit: null,
      products: [{ name: 'Mug', units: 8, revenue: null, unitCost: null, stock: 5, reasonCode: 'OK' }],
    });
  });

  it('hides an order line\u2019s totals and an amount written in a sentence', () => {
    const scrubbed = scrubMoney({
      lineItems: [{ title: 'Mug', quantity: 2, originalTotal: '710' }],
      checks: [{ code: 'COD_MISMATCH', detail: 'Courier collects 1,500.5 EGP, order #12 is 710 EGP' }],
      byCurrency: [{ currencyCode: 'EGP', total: 90 }],
      page: { currency: 'EGP', items: [], total: 40 },
      metric: { key: 'spend', value: null, knownValue: 55 },
    });
    expect(scrubbed).toEqual({
      lineItems: [{ title: 'Mug', quantity: 2, originalTotal: null }],
      checks: [{ code: 'COD_MISMATCH', detail: 'Courier collects [hidden], order #12 is [hidden]' }],
      byCurrency: [{ currencyCode: 'EGP', total: null }],
      page: { currency: 'EGP', items: [], total: 40 },
      metric: { key: 'spend', value: null, knownValue: null },
    });
  });

  it.each([
    ['Spend 500 EGP a day', 'Spend [hidden] a day'],
    ['Pay EGP 500 now', 'Pay [hidden] now'],
    ['Pay EGP 1,512.80.', 'Pay [hidden].'],
    ['Net -EGP 3.00 and EGP -4', 'Net [hidden] and [hidden]'],
    ['Pay EGP\u00a01,512.80 now', 'Pay [hidden] now'],
    ['From EGP 100.00 to EGP 80.50, then 64.29 EGP', 'From [hidden] to [hidden], then [hidden]'],
    ['It costs TRY 1,512.80', 'It costs [hidden]'],
  ])('hides the amount in %j', (text, shown) => {
    expect(scrubMoney({ why: text })).toEqual({ why: shown });
  });

  it.each(['Reorder 40 units by 2026-03-12', 'Sells 3.5 a day over 28 days', 'Order #1024 at 10:30', 'TOP 10 Tee', 'CUP 250 ml', 'TRY 3 times', 'TOP10-BLK', 'EGP', 'EGP100X', 'USD price list 2026', '12 March 2026', '40% of 90 sessions'])('leaves %j as it is', (text) => {
    expect(scrubMoney({ title: text })).toEqual({ title: text });
  });

  it('keeps the shape and counts of a cash section, without its figures', () => {
    const scrubbed = scrubMoney({
      groups: [{ count: 4, cashToCollect: { amount: 900, shipmentsWithAmount: 3, currency: 'EGP' } }],
      cashAtRisk: { byCurrency: [{ currencyCode: 'EGP', amount: 300, total: 300 }], shipments: 2 },
      cashMissing: { state: 'KNOWN', value: 50 },
      cash: 70,
    });
    expect(scrubbed).toEqual({
      groups: [{ count: 4, cashToCollect: { amount: null, shipmentsWithAmount: null, currency: 'EGP' } }],
      cashAtRisk: { byCurrency: [{ currencyCode: 'EGP', amount: null, total: null }], shipments: 2 },
      cashMissing: { state: 'KNOWN', value: null },
      cash: null,
    });
  });

  it('leaves out the slow stock value finding, and keeps a stock finding without its amounts', () => {
    const slow = { ruleId: 'inventory_slow_moving_value', area: 'INVENTORY', title: '90% of the stock value (109860 EGP) moves slowly' };
    const reorder = { ruleId: 'inventory_reorder_now', area: 'INVENTORY', title: 'Reorder 40 units of Mug', why: 'It sells 3 a day, about 900 EGP a week' };
    expect(scrubMoney({ items: [slow, reorder] })).toEqual({ items: [{ ...reorder, why: 'It sells 3 a day, about [hidden] a week' }] });
  });

  it('keeps dates and decimals as they are sent, and still hides money', () => {
    const at = new Date('2026-12-22T10:00:00.000Z');
    const scrubbed = scrubMoney({
      runs: [{ finishedAt: at, startedAt: null }],
      weight: new Prisma.Decimal('1.25'),
      price: new Prisma.Decimal('9.99'),
      paidOn: { refundedAt: at },
      custom: { toJSON: () => ({ orders: 3, revenue: 50 }) },
    });
    expect(scrubbed).toEqual({
      runs: [{ finishedAt: '2026-12-22T10:00:00.000Z', startedAt: null }],
      weight: '1.25',
      price: null,
      paidOn: { refundedAt: null },
      custom: { orders: 3, revenue: null },
    });
  });

  it('hides a product\u2019s profit and margin from a Viewer but keeps its name, units and sort (AHM-267)', () => {
    const answer = {
      ranking: { sort: 'MARGIN_LOW', metric: 'MARGIN_PCT_ASCENDING', unknownMarginProducts: 1 },
      items: [{ product: { title: 'Alpha' }, current: { soldUnits: 4, netProductRevenue: 380, cogs: 120, contributionBeforeAds: 260, marginPct: 68.42 } }],
    };
    expect(scrubMoney(answer)).toEqual({
      ranking: { sort: 'MARGIN_LOW', metric: 'MARGIN_PCT_ASCENDING', unknownMarginProducts: null },
      items: [{ product: { title: 'Alpha' }, current: { soldUnits: 4, netProductRevenue: null, cogs: null, contributionBeforeAds: null, marginPct: null } }],
    });
  });

  it('removes a figure that is only named by a sibling: evidence rows, labelled series and values with a currency', () => {
    const scrubbed = scrubMoney({
      evidence: [
        { key: 'roas', label: 'Return', value: 2.1, unit: 'x', state: 'KNOWN' },
        { key: 'sessions', label: 'Sessions', value: 900, unit: 'count', state: 'KNOWN' },
        { key: 'x', label: 'Net', value: 55, unit: 'EGP', state: 'KNOWN' },
      ],
      series: [{ metric: 'Spend', points: [1, 2, 3] }, { metric: 'Orders', points: [1, 2, 3] }],
      wallet: { value: 10, currency: 'EGP' },
    }) as { evidence: Array<{ value: unknown }>; series: Array<{ points: unknown }>; wallet: { value: unknown } };
    expect(scrubbed.evidence.map((e) => e.value)).toEqual([null, 900, null]);
    expect(scrubbed.series.map((s) => s.points)).toEqual([null, [1, 2, 3]]);
    expect(scrubbed.wallet.value).toBeNull();
  });

  it('leaves findings about money out of a list, and keeps the rest', () => {
    const list = scrubMoney({ items: [{ ruleId: 'money_margin_below_target', area: 'MONEY' }, { ruleId: 'campaign_efficiency_deterioration', area: 'ADS' }, { ruleId: 'customers_repeat_rate_dropping', area: 'CUSTOMERS', title: 'Repeat rate is dropping' }, { ruleId: 'delivery_events_late', area: 'DELIVERY' }] }) as { items: Array<{ ruleId: string }> };
    expect(list.items.map((i) => i.ruleId)).toEqual(['customers_repeat_rate_dropping', 'delivery_events_late']);
    expect(isMoneyFinding({ ruleId: 'refund_rate_deterioration', area: 'PRODUCTS' })).toBe(true);
    expect(isMoneyFinding({ ruleId: 'inventory_runway_risk', area: 'PRODUCTS' })).toBe(false);
    // The rule name alone is enough, also where a finding is sent without its area.
    expect(isMoneyFinding({ ruleId: 'cash_runs_low', area: 'MONEY', category: 'COMMERCE_HEALTH' })).toBe(true);
    expect(isMoneyFinding({ ruleId: 'cash_runs_low', category: 'COMMERCE_HEALTH' })).toBe(true);
  });

  it('does not change what it is given', () => {
    const input = { revenue: 5, nested: { cost: 1 } };
    scrubMoney(input);
    expect(input).toEqual({ revenue: 5, nested: { cost: 1 } });
  });

  it('drops a report’s commerce section when asked', () => {
    expect(scrubMoney({ content: { commerce: { orders: 3 }, fulfilment: { delivered: 2 } } }, { dropKeys: new Set(['commerce']) })).toEqual({ content: { commerce: null, fulfilment: { delivered: 2 } } });
  });
});

describe('the answer a store route sends', () => {
  const appFor = (role: string | undefined) => {
    const app = express();
    app.use((req, _res, next) => {
      req.context = { role } as never;
      next();
    });
    app.use('/v1/stores/:storeId', restrictMoneyResponse);
    app.get('/v1/stores/:storeId/something', (_req, res) => res.json({ orders: 3, revenue: 100, rows: [{ profit: 5, name: 'a' }] }));
    app.get('/v1/stores/:storeId/reports/abc', (_req, res) => res.json({ content: { commerce: { orders: 3 }, dataQuality: { missing: 1 } } }));
    return app;
  };

  it.each(['OWNER', 'ADMIN', 'ANALYST'])('%s gets everything', async (role) => {
    const response = await request(appFor(role)).get('/v1/stores/s/something');
    expect(response.body).toEqual({ orders: 3, revenue: 100, rows: [{ profit: 5, name: 'a' }] });
    expect(response.headers['x-metrico-money-restricted']).toBeUndefined();
  });

  it('a Viewer gets null for money and a header saying so', async () => {
    const response = await request(appFor('VIEWER')).get('/v1/stores/s/something');
    expect(response.body).toEqual({ orders: 3, revenue: null, rows: [{ profit: null, name: 'a' }] });
    expect(response.headers['x-metrico-money-restricted']).toBe('1');
    expect((await request(appFor('VIEWER')).get('/v1/stores/s/reports/abc')).body).toEqual({ content: { commerce: null, dataQuality: { missing: 1 } } });
  });
});

describe('the AI tools for someone who may not see money', () => {
  const storeId = '11111111-1111-4111-8111-111111111111';
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'c', version: '1' } };
  const call = (protocol: McpProtocolService, name: string, canViewMoney: boolean) =>
    protocol.handle(storeId, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {}, _meta: meta } }, { protocolVersion: '2026-07-28', method: 'tools/call', name }, { canViewMoney });
  const textOf = (response: { body: unknown }) => JSON.stringify(response.body);

  it('every money-only tool name is a real tool', () => {
    const names = new Set([...MCP_TOOLS, ...ADVISOR_MCP_TOOLS, ...MEMORY_MCP_TOOLS].map((t) => t.name));
    for (const name of MONEY_ONLY_TOOLS) expect(names.has(name), name).toBe(true);
  });

  it('refuses the tools that are money, without reading the data', async () => {
    const tools = { call: vi.fn().mockResolvedValue({ revenue: 100 }) };
    const protocol = new McpProtocolService({} as never, tools as never);
    for (const name of MONEY_ONLY_TOOLS) expect(textOf(await call(protocol, name, false))).toContain('cannot read money');
    expect(tools.call).not.toHaveBeenCalled();
    expect(textOf(await call(protocol, 'metrico_get_money_summary', true))).toContain('100');
  });

  it('refuses a product list ordered by profit or margin, since the order is itself money (AHM-267)', async () => {
    const tools = { call: vi.fn().mockResolvedValue({ items: [] }) };
    const protocol = new McpProtocolService({} as never, tools as never);
    const sorted = (sort: string, canViewMoney: boolean) =>
      protocol.handle(storeId, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'metrico_get_commerce', arguments: { surface: 'product_leaderboard', sort }, _meta: meta } }, { protocolVersion: '2026-07-28', method: 'tools/call', name: 'metrico_get_commerce' }, { canViewMoney });
    expect(textOf(await sorted('MARGIN_LOW', false))).toContain('cannot read money');
    expect(tools.call).not.toHaveBeenCalled();
    expect(textOf(await sorted('REVENUE', false))).not.toContain('cannot read money');
    expect(textOf(await sorted('MARGIN_LOW', true))).not.toContain('cannot read money');
  });

  it('answers the other tools with money removed, and a finding about money as refused', async () => {
    const tools = { call: vi.fn().mockResolvedValue({ orders: 4, revenue: 900, rows: [{ units: 2, cost: 7 }] }) };
    const protocol = new McpProtocolService({} as never, tools as never);
    const body = textOf(await call(protocol, 'metrico_get_customers', false));
    expect(body).toContain('"orders":4');
    expect(body).not.toContain('900');
    expect(body).not.toContain(':7');
    tools.call.mockResolvedValue({ ruleId: 'money_margin_below_target', area: 'MONEY', title: 'Margin is low' });
    expect(textOf(await call(protocol, 'metrico_get_finding', false))).toContain('cannot read money');
  });
});

describe('every store router has an answer to "who may see money here"', () => {
  const routes = readFileSync('src/routes.ts', 'utf8');
  const mounted = [...routes.matchAll(/router\.use\('\/v1\/stores\/:storeId\/([a-z\-/]+)', (\w+)\)/g)].map((m) => ({ path: m[1]!, name: m[2]! }));

  /** Money by nature: a Viewer is refused before any data is read. */
  const REFUSED = new Set(['memory', 'advisor', 'business-performance', 'ads', 'creatives', 'geo', 'advertising/reconciliation', 'costs']);
  /** Everything else is scrubbed on the way out by restrictMoneyResponse; listing it here records that someone decided. */
  const SCRUBBED = new Set(['demo', 'billing', 'integrations/shopify', 'integrations', 'analytics', 'pixel', 'commerce', 'delivery', 'shipments', 'orders', 'data-quality', 'reports', 'exports', 'report-links', 'report-schedules', 'saved-views', 'ai-connections', 'regions', 'integrations/meta/beta-access', 'integrations/meta', 'integrations/tiktok', 'integrations/google-ads', 'integrations/bosta', 'integrations/payment-gateways', 'intelligence', 'conversion-delivery', 'attribution', 'feature-flags', 'urgent-alerts', 'customers', 'event-delivery', 'tracking', 'inventory', 'business-brain', 'business-brain/coverage', 'findings', 'audit', 'sync-health', 'members', 'team', 'setup']);

  it('lists every router, so a new one forces a decision', () => {
    expect(mounted.length).toBeGreaterThan(30);
    for (const { path } of mounted) expect(REFUSED.has(path) || SCRUBBED.has(path), `${path} is not classified in tests/modules/stores/money-access.test.ts`).toBe(true);
  });

  it('refused routers really ask for the capability', () => {
    const imports = new Map([...routes.matchAll(/import \{([^}]+)\} from '(\.\/modules\/[^']+)'/g)].flatMap((m) => m[1]!.split(',').map((n) => [n.trim().split(' as ').pop()!, m[2]!] as const)));
    for (const { path, name } of mounted.filter((m) => REFUSED.has(m.path))) {
      const from = imports.get(name);
      expect(from, `${name} import`).toBeTruthy();
      const dir = `src/modules/${from!.split('/')[2]}`;
      const body = readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => /routes\.ts$/.test(f))
        .map((f) => readFileSync(`${dir}/${f}`, 'utf8'))
        .join('\n');
      expect(body, `${path} must use requireCapability('viewMoney')`).toContain("requireCapability('viewMoney')");
    }
  });
});
