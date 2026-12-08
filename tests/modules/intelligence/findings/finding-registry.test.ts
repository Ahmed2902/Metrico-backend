import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { buildDefaultFindingRegistry } from '../../../../src/modules/intelligence/findings/default-registry.js';
import { findingId } from '../../../../src/modules/intelligence/findings/finding-id.js';
import { evidenceItems } from '../../../../src/modules/intelligence/findings/evidence-items.js';
import { FindingRegistry } from '../../../../src/modules/intelligence/findings/finding-registry.js';
import { FINDING_AREAS } from '../../../../src/modules/intelligence/findings/finding.types.js';
import { campaignEfficiencyRule, creativeFatigueRule, marginTrapRule } from '../../../../src/modules/intelligence/rules/intelligence.rules.js';
import type { CampaignEvidence, CreativeEvidence, HistoricalMetrics, ProductEvidence } from '../../../../src/modules/intelligence/intelligence.types.js';

const start = new Date('2026-08-17T00:00:00.000Z');
const end = new Date('2026-08-23T00:00:00.000Z');
const now = new Date('2026-08-24T03:00:00.000Z');
const storeId = '11111111-1111-4111-8111-111111111111';
const registry = buildDefaultFindingRegistry();
const context = { storeId, now, courierMode: 'none' as const };

const metrics = (o: Partial<HistoricalMetrics> = {}): HistoricalMetrics => ({ spend: 1_000, impressions: 20_000, reach: 12_000, clicks: 600, purchases: 40, purchaseValue: 4_000, roas: 4, cpa: 25, ctr: 0.03, cpc: 1.67, cpm: 50, frequency: 1.7, ...o });
const creative = (o: Partial<CreativeEvidence> = {}): CreativeEvidence => ({ entityId: 'creative-local', externalEntityId: 'creative-meta', name: 'UGC 1', currency: 'USD', spendShare: 0.25, start, end, current: metrics(), comparison: metrics(), ...o });
const campaign = (o: Partial<CampaignEvidence> = {}): CampaignEvidence => ({ entityId: 'campaign-local', externalEntityId: 'campaign-meta', name: 'Prospecting', currency: 'USD', spendShare: 0.4, start, end, current: metrics(), comparison: metrics(), ...o });
const fatigued = () => creative({ current: metrics({ frequency: 2.4, ctr: 0.02, cpa: 32, roas: 3.1 }), comparison: metrics({ frequency: 1.7, ctr: 0.03, cpa: 25, roas: 4 }) });

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('Finding registry (AHM-175)', () => {
  it('registers every rule id the source can emit', () => {
    const emitted = new Set<string>();
    for (const file of sourceFiles(join(process.cwd(), 'src/modules'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/ruleId:\s*'([a-z0-9_]+)'/g)) emitted.add(match[1]!);
    }
    expect(emitted.size).toBeGreaterThan(20);
    expect([...emitted].filter((ruleId) => !registry.describe(ruleId))).toEqual([]);
  });

  it('matches the generated unified entity rule ids by prefix', () => {
    expect(registry.describe('unified_campaign_spend_up_efficiency_down')?.area).toBe('ADS');
    expect(registry.describe('unified_group_cpc_deterioration')?.area).toBe('ADS');
    expect(registry.describe('unified_ad_ctr_deterioration')?.area).toBe('ADS');
    expect(registry.describe('something_new')).toBeNull();
  });

  it('puts every rule in a known area and rejects duplicates', () => {
    for (const rule of registry.list()) expect(FINDING_AREAS).toContain(rule.area);
    expect(() => new FindingRegistry().register([registry.list()[0]!, registry.list()[0]!])).toThrow(/already registered/);
  });

  it('turns creativeFatigueRule output into a Finding without changing the rule result', () => {
    const draft = creativeFatigueRule(fatigued());
    expect(draft).not.toBeNull();
    const before = JSON.stringify(draft);
    const finding = registry.toFinding(draft!, context)!;
    expect(JSON.stringify(draft)).toBe(before);
    expect(finding).toMatchObject({
      area: 'ADS',
      ruleId: 'creative_fatigue_symptoms',
      severity: draft!.severity,
      title: draft!.title,
      why: draft!.summary,
      subject: { type: 'CREATIVE', id: 'creative-local' },
      impact: { amount: null, currency: 'USD', state: 'UNKNOWN', score: draft!.impactScore },
      confidence: { level: draft!.evidenceQuality, score: draft!.confidenceScore },
      courierMode: 'none',
      freshness: { observationStart: start.toISOString(), observationEnd: end.toISOString(), evaluatedAt: now.toISOString() },
    });
    expect(finding.nextCheck.length).toBeGreaterThan(10);
    expect(finding.suggestion).toBe(draft!.suggestedAction);
    expect(finding.explanation.summary.length).toBeGreaterThan(10);
    expect(finding.explanation.steps[0]).toContain('Looked at 17 Aug 2026 to 23 Aug 2026');
    expect(finding.explanation.steps.join(' ')).toContain('Rule:');
  });

  it('flattens evidence with labels, units and sources', () => {
    const finding = registry.toFinding(campaignEfficiencyRule(campaign({ current: metrics({ spend: 1_500, roas: 2.8, cpa: 36 }), comparison: metrics() }))!, context)!;
    const byKey = new Map(finding.evidence.map((e) => [e.key, e]));
    expect(byKey.get('current.roas')).toMatchObject({ label: 'Current ROAS', value: 2.8, unit: 'NUMBER', state: 'KNOWN', source: 'Meta (provider-reported)' });
    expect(byKey.get('current.spend')).toMatchObject({ unit: 'CURRENCY', value: 1_500 });
    expect(byKey.get('changes.roas')?.unit).toBe('RATIO');
    expect(byKey.has('currency')).toBe(false);
    expect(byKey.has('source')).toBe(false);
  });

  it('never turns a missing number into 0', () => {
    const items = evidenceItems({ attributionPrecision: 'META_PROVIDER', limitations: [], evidence: { currency: 'USD', current: { cpa: null, roas: Number.NaN, spend: 0 } } });
    expect(items.find((i) => i.key === 'current.cpa')).toMatchObject({ value: null, state: 'UNKNOWN' });
    expect(items.find((i) => i.key === 'current.roas')).toMatchObject({ value: null, state: 'UNKNOWN' });
    // A real zero stays a real zero.
    expect(items.find((i) => i.key === 'current.spend')).toMatchObject({ value: 0, state: 'KNOWN' });
  });

  it('explains common numbers in plain words and leaves unknown ones without an explanation', () => {
    const items = evidenceItems({ attributionPrecision: 'META_PROVIDER', limitations: [], evidence: { currency: 'USD', current: { roas: 2.1, widgetCount: 3 }, changes: { roas: -0.2 } } });
    expect(items.find((i) => i.key === 'current.roas')!.explanation).toContain('divided by what was spent');
    expect(items.find((i) => i.key === 'changes.roas')!.explanation).toContain('comparison period');
    expect(items.find((i) => i.key === 'current.widgetCount')!.explanation).toBeNull();
  });

  it('pairs a number with its earlier value and works out the movement', () => {
    const items = evidenceItems({ attributionPrecision: 'META_PROVIDER', limitations: [], evidence: { currency: 'USD', current: { roas: 1.5, spend: 100 }, comparison: { roas: 2, spend: 0 }, cost: 120, previousCost: 100 } });
    expect(items.find((i) => i.key === 'current.roas')).toMatchObject({ previous: { value: 2, state: 'KNOWN' }, change: { absolute: -0.5, percent: -0.25 } });
    expect(items.find((i) => i.key === 'current.spend')).toMatchObject({ previous: { value: 0 }, change: { absolute: 100, percent: null } });
    expect(items.find((i) => i.key === 'cost')).toMatchObject({ change: { absolute: 20 } });
    expect(items.find((i) => i.key === 'comparison.roas')!.previous).toBeNull();
  });

  it('marks values that depend on partly mapped or partly costed inputs as PARTIAL', () => {
    const product: ProductEvidence = {
      entityId: 'p1', externalEntityId: 'gid://p1', name: 'Shirt', currency: 'USD', revenue: 5_000, netRevenue: 4_800, units: 90, revenueShare: 0.3,
      mappedMetaSpend: 1_000, mappedImpressions: 30_000, mappedSpendShare: 0.4, mappedProviderValue: 4_000, providerRoas: 4, mappingConfidence: 0.9, mappingCoverage: 0.5,
      contributionBeforeAds: 600, contributionAfterAds: -400, costCoverage: 1, inventoryTrusted: true, stockAvailable: 100, recentUnitsPerDay: 5, daysCover: 20,
    };
    const draft = marginTrapRule(product, { start, end })!;
    // The rule itself now needs every cost; the evidence labelling still has to cope with partial cost inputs from other rules.
    draft.evidence.costCoverage = 0.85;
    const finding = registry.toFinding(draft, context)!;
    const state = (key: string) => finding.evidence.find((e) => e.key === key)?.state;
    expect(state('mappedMetaSpend')).toBe('PARTIAL');
    expect(state('contributionAfterAds')).toBe('PARTIAL');
    expect(state('providerRoas')).toBe('KNOWN');
    expect(finding.confidence.limitations.map((l) => l.code)).toContain('MAPPING_COVERAGE_PARTIAL');
  });

  it('keeps the same id for the same condition on a later day, and differs by store, rule and subject', () => {
    const today = creativeFatigueRule(fatigued())!;
    const nextDay = creativeFatigueRule({ ...fatigued(), start: new Date(start.getTime() + 86_400_000), end: new Date(end.getTime() + 86_400_000) })!;
    expect(nextDay.observationStart).not.toEqual(today.observationStart);
    expect(findingId(storeId, nextDay)).toBe(findingId(storeId, today));
    expect(findingId('22222222-2222-4222-8222-222222222222', today)).not.toBe(findingId(storeId, today));
    expect(findingId(storeId, { ...today, entityId: 'creative-2' })).not.toBe(findingId(storeId, today));
    expect(findingId(storeId, { ...today, ruleId: 'video_retention_deterioration' })).not.toBe(findingId(storeId, today));
    expect(findingId(storeId, today)).toMatch(/^fnd_[0-9a-f]{32}$/);
  });

  it('has no field that could act on an external platform', () => {
    const finding = registry.toFinding(creativeFatigueRule(fatigued())!, context)!;
    const keys = Object.keys(finding);
    expect(keys.filter((k) => /action|apply|execute|mutation|pause|budget/i.test(k))).toEqual([]);
  });

  it('records the courier mode it was generated under', () => {
    const finding = registry.toFinding(creativeFatigueRule(fatigued())!, { ...context, courierMode: 'bosta' })!;
    expect(finding.courierMode).toBe('bosta');
  });

  it('uses a supplied entity name when the rule carries none', () => {
    const finding = registry.toFinding(creativeFatigueRule(fatigued())!, { ...context, names: new Map([['CREATIVE:creative-local', 'UGC hero']]) })!;
    expect(finding.subject.name).toBe('UGC hero');
  });
});
