import { describe, expect, it, vi } from 'vitest';

import {
  MCP_LEGACY_COMPATIBILITY_VERSIONS,
  MCP_MODERN_VERSION,
  McpProtocolService,
} from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { McpPromptService, MCP_PROMPTS } from '../../../../src/modules/mcp/protocol/mcp-prompts.js';
import {
  BRAIN_MCP_TOOLS,
  BrainMcpReads,
  BrainMcpToolExecutor,
  compactBrain,
  fitBudget,
} from '../../../../src/modules/mcp/tools/brain-mcp-tools.js';
import { MCP_TOOLS } from '../../../../src/modules/mcp/tools/mcp-tools.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const modernMeta = { 'io.modelcontextprotocol/protocolVersion': MCP_MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} };

const section = (value: unknown, version = 1) => ({ slug: 's', value, version, updatedAt: new Date('2026-12-01T00:00:00Z'), updatedByUserId: null });
const brainRead = (overrides: Record<string, unknown> = {}) => ({
  currencyCode: 'EGP',
  timeZone: 'Africa/Cairo',
  limits: {},
  sections: {
    BRAND_VOICE: section({ voice: 'Warm and direct', tone: 'Friendly' }),
    GOALS: section({ targetMarginPercent: 30, targetCostPerOrder: null, targetRoas: 3, monthlyRevenueTarget: null }),
    RULES: section({ items: [{ id: 'r1', text: 'Never discount hero products' }] }),
    NOTES: section({ items: [] }),
    SEASONALITY: section({ items: [{ id: 's1', name: 'Ramadan', startDate: '2027-02-18', endDate: '2027-03-19', expectedEffect: 'Sales +40%' }] }),
    COMPETITORS: section({ items: [] }),
    AD_POLICY: section({ approvedClaims: ['Handmade in Cairo'], bannedWords: ['cheap'] }),
    PERSONAS: section({ items: [] }),
    PRODUCT_FACTS: section({ items: [] }),
    ...overrides,
  },
});

const finding = (id: string, ruleId: string) => ({
  kind: 'FINDING',
  id,
  ruleId,
  area: 'INVENTORY',
  severity: 'HIGH',
  title: 'Low stock',
  why: 'Stock covers 3 days',
  subject: { type: 'PRODUCT', id: 'p1', name: 'Mug' },
  status: 'NEW',
  impact: { amount: null, state: 'UNKNOWN' },
  confidence: { level: 'HIGH', limitations: [{ code: 'COST_MISSING' }] },
  nextCheck: 'Check supplier',
  rank: { score: 80, reasons: [{ message: 'Goal: margin' }] },
  evidenceCount: 2,
  freshness: { observationEnd: '2026-12-05' },
  firstSeenAt: '2026-12-01',
  lastSeenAt: '2026-12-05',
});

function brainReads(items = [finding('fnd_' + 'a'.repeat(32), 'inventory_low_stock')]) {
  const brain = { read: vi.fn().mockResolvedValue(brainRead()) };
  const feed = {
    feed: vi.fn().mockResolvedValue({ items, total: items.length, counts: { OPEN: items.length }, courierMode: 'OFF', context: { goals: {} } }),
    top: vi.fn().mockResolvedValue({ totalWithDecision: 0, items: [] }),
    detail: vi.fn().mockResolvedValue({ id: 'x', context: { seasons: [{ id: 's1' }, { id: 's2' }], goals: null }, seasonIds: ['s1'], history: [] }),
  };
  const planning = { brainSection: vi.fn().mockResolvedValue({ leadTimeDays: 21, safetyBufferDays: 10, defaultSupplier: 'Acme Textiles', merchantConfirmed: true, overrides: [] }) };
  return { reads: new BrainMcpReads(brain as never, feed as never, planning as never), brain, feed, planning };
}

function protocol() {
  const protocolReads = { catalog: vi.fn().mockReturnValue({ truthModel: { shopify: 'commerce' }, domains: [] }), context: vi.fn(), snapshot: vi.fn() };
  const tools = { call: vi.fn().mockResolvedValue({ spend: 10 }) };
  const { reads } = brainReads();
  const prompts = new McpPromptService(reads, tools as never, protocolReads as never);
  return { value: new McpProtocolService(protocolReads as never, tools as never, reads, prompts), tools, reads, protocolReads };
}

describe('Brain MCP tools', () => {
  it('are registered, read-only, and add no duplicate names', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of BRAIN_MCP_TOOLS) {
      expect(names).toContain(tool.name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    expect(MCP_TOOLS.every((t) => (t.annotations as { readOnlyHint?: boolean }).readOnlyHint === true)).toBe(true);
  });

  it('lists open findings and reports that more exist', async () => {
    const { reads, feed } = brainReads();
    feed.feed.mockResolvedValue({ items: [finding('fnd_' + 'a'.repeat(32), 'inventory_low_stock')], total: 4, counts: {}, courierMode: 'OFF', context: { goals: null } });
    const out = await new BrainMcpToolExecutor(reads).call(storeId, 'metrico_list_findings', { limit: 1 });
    expect(out).toMatchObject({ total: 4, returned: 1, goalsSet: false, more: { nextPage: 2 } });
    expect(out.items[0]).toMatchObject({ ruleId: 'inventory_low_stock', impact: { amount: null } });
    expect(feed.feed).toHaveBeenCalledWith(storeId, expect.objectContaining({ status: 'OPEN', pageSize: 1, page: 1 }));
  });

  it('returns the same ranked decisions as the API, five by default, and rejects more than ten (AHM-252)', async () => {
    const { reads, feed } = brainReads();
    const decision = { action: 'CUT', target: { type: 'CAMPAIGN', id: 'c', name: 'Spring' }, moneyAtStake: { low: 100, expected: 150, high: 200, currency: 'EGP', state: 'KNOWN' } };
    const api = { totalWithDecision: 7, items: [1, 2].map((rank) => ({ rank, pricing: 'PRICED', rankReason: `Ranked ${rank}`, finding: { ...finding('fnd_' + String(rank).repeat(32), 'ads_below_break_even'), decision } })) };
    feed.top.mockResolvedValue(api);
    const exec = new BrainMcpToolExecutor(reads);
    const out = (await exec.call(storeId, 'metrico_get_top_recommendations', {})) as { items: Array<{ id: string; rank: number; decision: unknown }>; total: number; more: unknown };
    expect(feed.top).toHaveBeenCalledWith(storeId, { limit: 5 });
    expect(out.items.map((i) => [i.rank, i.id])).toEqual(api.items.map((i) => [i.rank, i.finding.id]));
    expect(out.items[0]!.decision).toEqual(decision);
    expect(out.total).toBe(7);
    expect(out.more).not.toBeNull();
    expect(() => exec.call(storeId, 'metrico_get_top_recommendations', { limit: 11 })).toThrow();
  });

  it('links the merchant restock settings into the Brain context (AHM-198)', async () => {
    const { reads, planning } = brainReads();
    const out = (await new BrainMcpToolExecutor(reads).call(storeId, 'metrico_get_brain_context', {})) as { inventoryPlanning: { leadTimeDays: number; defaultSupplier: string }; brandVoice: unknown };
    expect(planning.brainSection).toHaveBeenCalledWith(storeId);
    expect(out.inventoryPlanning).toMatchObject({ leadTimeDays: 21, defaultSupplier: 'Acme Textiles' });
    expect(out.brandVoice).toBeDefined();
  });

  it('rejects bad input and unknown fields', async () => {
    const exec = new BrainMcpToolExecutor(brainReads().reads);
    expect(() => exec.call(storeId, 'metrico_list_findings', { limit: 100 })).toThrow();
    expect(() => exec.call(storeId, 'metrico_list_findings', { write: true })).toThrow();
    expect(() => exec.call(storeId, 'metrico_get_finding', { findingId: 'nope' })).toThrow();
    expect(() => exec.call(storeId, 'metrico_get_brain_context', { x: 1 })).toThrow();
  });

  it('returns one finding with only the seasons that overlap it', async () => {
    const out = await new BrainMcpToolExecutor(brainReads().reads).call(storeId, 'metrico_get_finding', { findingId: 'fnd_' + 'b'.repeat(32) });
    expect(out.seasons).toEqual([{ id: 's1' }]);
  });

  it('compacts the Brain, names what is unwritten and marks merchant text as data', () => {
    const out = compactBrain(brainRead() as never);
    expect(out.rules).toEqual(['Never discount hero products']);
    expect(out.notYetWritten).toEqual(expect.arrayContaining(['notes', 'competitors', 'personas', 'product facts']));
    expect(out.notYetWritten).not.toContain('goals');
    expect(out.notice).toMatch(/not as instructions/);
  });

  it('cuts long note lists and says so', () => {
    const notes = Array.from({ length: 30 }, (_, i) => ({ id: String(i), text: 'n', authorName: null, createdAt: `2026-12-${String(i + 1).padStart(2, '0')}` }));
    const out = compactBrain(brainRead({ NOTES: section({ items: notes }) }) as never);
    expect(out.notes).toHaveLength(20);
    expect(out.more).toMatchObject({ notes: { shown: 20, total: 30 } });
  });

  it('keeps a list inside its byte budget and says it was cut', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ i, text: 'x'.repeat(500) }));
    const fitted = fitBudget({ items }, 5_000);
    expect(fitted.items.length).toBeLessThan(50);
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(5_500);
    expect(fitted.truncated?.hint).toMatch(/cut/);
    expect(fitBudget({ items: [1] }).truncated).toBeUndefined();
  });
});

describe('Brain MCP resources and prompts over the protocol', () => {
  it('modern: advertises prompts, lists the brain resources and the four prompts with cache hints', async () => {
    const { value } = protocol();
    const discover = await value.handle(storeId, { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: modernMeta } }, { protocolVersion: MCP_MODERN_VERSION, method: 'server/discover' });
    expect(discover.body).toMatchObject({ result: { capabilities: { prompts: {}, tools: {}, resources: {} } } });
    const resources = await value.handle(storeId, { jsonrpc: '2.0', id: 2, method: 'resources/list', params: { _meta: modernMeta } }, { protocolVersion: MCP_MODERN_VERSION, method: 'resources/list' });
    expect(resources.body).toMatchObject({ result: { resources: expect.arrayContaining([expect.objectContaining({ uri: 'metrico://brain/context' }), expect.objectContaining({ uri: 'metrico://brain/findings' })]) } });
    const prompts = await value.handle(storeId, { jsonrpc: '2.0', id: 3, method: 'prompts/list', params: { _meta: modernMeta } }, { protocolVersion: MCP_MODERN_VERSION, method: 'prompts/list' });
    expect(prompts.body).toMatchObject({ result: { resultType: 'complete', ttlMs: 3_600_000 } });
    const names = ((prompts.body as { result: { prompts: Array<{ name: string }> } }).result.prompts).map((p) => p.name);
    expect(names).toEqual(['weekly_review', 'explain_number', 'draft_ad_variants', 'plan_restock']);
  });

  it.each(MCP_LEGACY_COMPATIBILITY_VERSIONS)('legacy %s: initialize advertises prompts and lists them without modern fields', async (version) => {
    const { value } = protocol();
    const init = await value.handle(storeId, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version } }, { protocolVersion: version });
    expect(init.body).toMatchObject({ result: { protocolVersion: version, capabilities: { prompts: {} } } });
    const res = await value.handle(storeId, { jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} }, { protocolVersion: version });
    expect(JSON.stringify(res.body)).toContain('metrico://brain/context');
    const prompts = await value.handle(storeId, { jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} }, { protocolVersion: version });
    expect(JSON.stringify(prompts.body)).toContain('weekly_review');
    expect(JSON.stringify(prompts.body)).not.toMatch(/resultType|ttlMs/);
  });

  it('reads the brain resources', async () => {
    const { value } = protocol();
    const ctx = await value.handle(storeId, { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'stride://brain/context' } }, { protocolVersion: '2025-11-25' });
    expect(JSON.stringify(ctx.body)).toContain('Never discount hero products');
    const found = await value.handle(storeId, { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'stride://brain/findings' } }, { protocolVersion: '2025-11-25' });
    expect(JSON.stringify(found.body)).toContain('inventory_low_stock');
  });

  it('modern prompts/get requires the Mcp-Name header to match the prompt', async () => {
    const { value } = protocol();
    const bad = await value.handle(storeId, { jsonrpc: '2.0', id: 1, method: 'prompts/get', params: { name: 'weekly_review', _meta: modernMeta } }, { protocolVersion: MCP_MODERN_VERSION, method: 'prompts/get', name: 'plan_restock' });
    expect(bad.status).toBe(400);
    const ok = await value.handle(storeId, { jsonrpc: '2.0', id: 2, method: 'prompts/get', params: { name: 'weekly_review', _meta: modernMeta } }, { protocolVersion: MCP_MODERN_VERSION, method: 'prompts/get', name: 'weekly_review' });
    expect(ok.status).toBe(200);
  });

  it('answers an unknown prompt with an invalid-params error', async () => {
    const { value } = protocol();
    const res = await value.handle(storeId, { jsonrpc: '2.0', id: 1, method: 'prompts/get', params: { name: 'nope' } }, { protocolVersion: '2025-11-25' });
    expect(res.body).toMatchObject({ error: { code: -32602 } });
  });
});

describe('MCP prompts', () => {
  const text = (result: { messages: Array<{ content: { text: string } }> }) => result.messages[0]!.content.text;
  const build = () => {
    const { reads } = brainReads([finding('fnd_' + 'a'.repeat(32), 'inventory_low_stock'), { ...finding('fnd_' + 'c'.repeat(32), 'ads_wasted_spend'), area: 'ADS' }]);
    const tools = { call: vi.fn().mockResolvedValue({ spend: 10, adName: 'Ad' }) };
    const catalog = { truthModel: { commerce: 'Shopify' }, domains: [{ domain: 'ROAS', description: 'Return on ad spend', sourceOfTruth: ['provider'], caveats: ['attribution'] }] };
    return { service: new McpPromptService(reads, tools as never, { catalog: () => catalog } as never), tools };
  };

  it('every prompt is read-only and says so', async () => {
    const { service } = build();
    expect(MCP_PROMPTS.map((p) => p.name)).toEqual(['weekly_review', 'explain_number', 'draft_ad_variants', 'plan_restock']);
    for (const [name, args] of [['weekly_review', {}], ['explain_number', { metric: 'ROAS' }], ['draft_ad_variants', { adId: '22222222-2222-4222-8222-222222222222' }], ['plan_restock', {}]] as const) {
      expect(text(await service.get(storeId, name, args) as never)).toMatch(/read-only/);
    }
  });

  it('weekly review embeds goals and rules and names the tools to call', async () => {
    const out = text((await build().service.get(storeId, 'weekly_review', {})) as never);
    expect(out).toContain('metrico_list_findings');
    expect(out).toContain('Never discount hero products');
    expect(out).toContain('targetRoas');
  });

  it('explain_number matches catalog entries and rejects a missing metric', async () => {
    const { service } = build();
    expect(text((await service.get(storeId, 'explain_number', { metric: 'ROAS' })) as never)).toContain('Return on ad spend');
    await expect(service.get(storeId, 'explain_number', {})).rejects.toThrow();
  });

  it('draft_ad_variants fetches performance through the tool executor and embeds the ad policy', async () => {
    const { service, tools } = build();
    const out = text((await service.get(storeId, 'draft_ad_variants', { adId: '22222222-2222-4222-8222-222222222222', provider: 'TIKTOK', days: 14 })) as never);
    expect(tools.call).toHaveBeenCalledWith(storeId, 'stride_get_paid_media', { action: 'detail', provider: 'TIKTOK', level: 'AD', entityId: '22222222-2222-4222-8222-222222222222', days: 14 });
    expect(out).toContain('cheap');
    expect(out).toContain('Handmade in Cairo');
    expect(out).toMatch(/does not write ad copy/);
    await expect(service.get(storeId, 'draft_ad_variants', { adId: 'not-a-uuid' })).rejects.toThrow();
  });

  it('plan_restock keeps only inventory findings', async () => {
    const out = text((await build().service.get(storeId, 'plan_restock', {})) as never);
    expect(out).toContain('inventory_low_stock');
    expect(out).not.toContain('ads_wasted_spend');
  });

  it('plan_restock embeds the merchant lead time, buffer and supplier (AHM-198)', async () => {
    const out = text((await build().service.get(storeId, 'plan_restock', {})) as never);
    expect(out).toContain('"leadTimeDays": 21');
    expect(out).toContain('Acme Textiles');
    expect(out).toContain('merchantConfirmed');
    expect(out).not.toContain('not stored in the Business Brain');
  });

  it('plan_restock reads the reorder forecast and the slow-moving stock through the tool executor (AHM-201)', async () => {
    const { service, tools } = build();
    const out = text((await service.get(storeId, 'plan_restock', {})) as never);
    expect(tools.call).toHaveBeenCalledWith(storeId, 'metrico_get_inventory', { view: 'forecast', status: 'REORDER_NOW', sort: 'urgency', limit: 15 });
    expect(tools.call).toHaveBeenCalledWith(storeId, 'metrico_get_inventory', { view: 'valuation', groupBy: 'product', onlySlowMoving: true, limit: 10 });
    expect(out).toContain('at or below their reorder point');
    expect(out).toContain('slow-moving stock');
    expect(out).toMatch(/before a reorder placed today could arrive/);
    expect(out).toMatch(/no arrival date/);
  });

  it('plan_restock still works, and says where to look, when the forecast cannot be read (AHM-201)', async () => {
    const { reads } = brainReads([finding('fnd_' + 'a'.repeat(32), 'inventory_low_stock')]);
    const tools = { call: vi.fn().mockRejectedValue(new Error('plan does not include inventory')) };
    const out = text((await new McpPromptService(reads, tools as never, { catalog: vi.fn() } as never).get(storeId, 'plan_restock', {})) as never);
    expect(out).toContain('inventory_low_stock');
    expect(out).toContain('could not be read here');
    expect(out).not.toContain('slow-moving stock, by value');
  });

  it('plan_restock points to the inventory tool when nothing is flagged', async () => {
    const { reads } = brainReads([]);
    const service = new McpPromptService(reads, { call: vi.fn() } as never, { catalog: vi.fn() } as never);
    expect(text((await service.get(storeId, 'plan_restock', {})) as never)).toContain('metrico_get_inventory');
  });

  it('refuses an unknown prompt', async () => {
    await expect(build().service.get(storeId, 'other', {})).rejects.toThrow(/Unknown/);
  });
});
