import type { RecommendationDraft } from '../intelligence.types.js';
import { resolveDecision } from './decision.js';
import { evidenceItems } from './evidence-items.js';
import { findingId, subjectKey } from './finding-id.js';
import { explainFinding } from './finding-explanation.js';
import type { Finding, FindingArea, FindingContext, FindingRuleDescriptor } from './finding.types.js';

/** "1 units" reads "1 unit", in the words of every rule. "2.1 units" and "11 units" stay. */
export const oneOf = (text: string) => text.replace(/(?<![\d.,])1 (unit|day|order|week|variant|customer|parcel|ad)s\b/g, '1 $1');

/** "99541.2 EGP" reads "99,541 EGP": one way to write money in the words of every rule. Under 100, the cents stay because they matter. */
export const moneyWords = (text: string, currencies: ReadonlyArray<string | null | undefined>) =>
  [...new Set(currencies)].reduce<string>(
    (out, currency) =>
      currency && /^[A-Z]{3}$/.test(currency)
        ? out.replace(new RegExp(`(?<![\\d.,])(\\d[\\d,]*(?:\\.\\d+)?) ${currency}\\b`, 'g'), (_all, digits: string) => {
            const value = Number(digits.replaceAll(',', ''));
            return `${value.toLocaleString('en-US', { maximumFractionDigits: value < 100 ? 2 : 0 })} ${currency}`;
          })
        : out,
    text,
  );

/**
 * Each domain registers the rules it owns. The rule functions themselves are not touched: they still
 * return a RecommendationDraft, and the registry turns that into a Finding.
 */
export class FindingRegistry {
  private readonly exact = new Map<string, FindingRuleDescriptor>();
  private readonly prefixes: FindingRuleDescriptor[] = [];

  register(descriptors: readonly FindingRuleDescriptor[]): this {
    for (const descriptor of descriptors) {
      if (descriptor.ruleId.endsWith('*')) {
        if (this.prefixes.some((p) => p.ruleId === descriptor.ruleId)) throw new Error(`Finding rule already registered: ${descriptor.ruleId}`);
        this.prefixes.push(descriptor);
        this.prefixes.sort((a, b) => b.ruleId.length - a.ruleId.length);
      } else {
        if (this.exact.has(descriptor.ruleId)) throw new Error(`Finding rule already registered: ${descriptor.ruleId}`);
        this.exact.set(descriptor.ruleId, descriptor);
      }
    }
    return this;
  }

  describe(ruleId: string): FindingRuleDescriptor | null {
    const exact = this.exact.get(ruleId);
    if (exact) return exact;
    return this.prefixes.find((p) => ruleId.startsWith(p.ruleId.slice(0, -1))) ?? null;
  }

  list(): FindingRuleDescriptor[] {
    return [...this.exact.values(), ...this.prefixes];
  }

  byArea(area: FindingArea): FindingRuleDescriptor[] {
    return this.list().filter((d) => d.area === area);
  }

  /** Null when no domain registered the rule. The caller reports it instead of guessing an area. */
  toFinding(rawDraft: RecommendationDraft, context: FindingContext): Finding | null {
    const stake = rawDraft.decision?.moneyAtStake;
    const currencies = [typeof rawDraft.evidence?.currency === 'string' ? rawDraft.evidence.currency : null, stake?.currency];
    const words = (text: string) => moneyWords(oneOf(text), currencies);
    const draft = {
      ...rawDraft,
      title: words(rawDraft.title),
      summary: words(rawDraft.summary),
      suggestedAction: rawDraft.suggestedAction ? words(rawDraft.suggestedAction) : rawDraft.suggestedAction,
      decision: rawDraft.decision
        ? {
            ...rawDraft.decision,
            ...(stake ? { moneyAtStake: { ...stake, basis: words(stake.basis) } } : {}),
            ...(rawDraft.decision.because ? { because: rawDraft.decision.because.map((b) => ({ ...b, summary: words(b.summary) })) } : {}),
          }
        : rawDraft.decision,
    };
    const descriptor = this.describe(draft.ruleId);
    if (!descriptor) return null;
    const currency = typeof draft.evidence?.currency === 'string' ? draft.evidence.currency : null;
    const subjectId = draft.entityId ?? draft.externalEntityId;
    const name = draft.entityName ?? (subjectId ? context.names?.get(`${draft.entityType}:${subjectId}`) ?? null : null);
    const evaluatedAt = context.now.toISOString();
    const evidence = evidenceItems(draft);
    const subject = { type: draft.entityType, id: subjectId ?? (subjectKey(draft) || null), name };
    const decision = draft.decision ? resolveDecision(draft.decision, { type: subject.type, id: subject.id, name: subject.name }, currency) : null;
    return {
      id: findingId(context.storeId, draft),
      area: descriptor.area,
      ruleId: draft.ruleId,
      ruleVersion: draft.ruleVersion,
      category: draft.category,
      severity: draft.severity,
      subject,
      title: draft.title,
      why: draft.summary,
      explanation: explainFinding(draft, descriptor, evidence),
      suggestion: draft.suggestedAction ? draft.suggestedAction : null,
      decision,
      // Money at stake comes only from a rule that worked it out (its decision). Otherwise it stays Unknown, never 0.
      impact: decision && decision.moneyAtStake.state !== 'UNKNOWN'
        ? { amount: decision.moneyAtStake.expected, low: decision.moneyAtStake.low, high: decision.moneyAtStake.high, horizonDays: decision.moneyAtStake.horizonDays, basis: decision.moneyAtStake.basis, currency: decision.moneyAtStake.currency ?? currency, state: decision.moneyAtStake.state, score: draft.impactScore }
        : { amount: null, basis: decision?.moneyAtStake.basis ?? null, currency, state: 'UNKNOWN', score: draft.impactScore },
      confidence: { level: draft.evidenceQuality, score: draft.confidenceScore, limitations: draft.limitations.map((l) => ({ code: l.code, message: l.message })) },
      evidence,
      nextCheck: descriptor.nextCheck,
      freshness: {
        observationStart: draft.observationStart.toISOString(),
        observationEnd: draft.observationEnd.toISOString(),
        comparisonStart: draft.comparisonStart ? draft.comparisonStart.toISOString() : null,
        comparisonEnd: draft.comparisonEnd ? draft.comparisonEnd.toISOString() : null,
        evaluatedAt,
      },
      courierMode: context.courierMode,
      firstSeenAt: evaluatedAt,
      lastSeenAt: evaluatedAt,
    };
  }
}
