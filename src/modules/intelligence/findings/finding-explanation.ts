import type { RecommendationDraft } from '../intelligence.types.js';
import { recommendationThreshold } from '../recommendations/recommendation-public-contract.js';
import type { Finding, FindingRuleDescriptor } from './finding.types.js';
import type { EvidenceItem } from './finding.types.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function plainDate(value: Date): string {
  return `${value.getUTCDate()} ${MONTHS[value.getUTCMonth()]} ${value.getUTCFullYear()}`;
}

function span(start: Date, end: Date): string {
  return `${plainDate(start)} to ${plainDate(end)}`;
}

/**
 * Plain steps for how a finding was reached, built only from what the rule recorded: the windows it read, the rule's
 * published threshold (when it has one), how many of its numbers were known, and what limits it. Nothing is invented.
 */
export function explainFinding(draft: RecommendationDraft, descriptor: FindingRuleDescriptor, evidence: EvidenceItem[]): Finding['explanation'] {
  const steps: string[] = [];
  steps.push(`Looked at ${span(draft.observationStart, draft.observationEnd)}.`);
  if (draft.comparisonStart && draft.comparisonEnd) {
    steps.push(`Compared it with the period before, ${span(draft.comparisonStart, draft.comparisonEnd)}.`);
  } else if (evidence.some((item) => item.key.startsWith('weeks.'))) {
    steps.push('Compared the same number week by week across the period, oldest to newest.');
  }
  const threshold = recommendationThreshold(draft.ruleId);
  steps.push(threshold ? `Rule: ${threshold.description}` : `Rule: ${descriptor.description}`);

  const numbers = evidence.filter((item) => item.unit !== 'TEXT' && item.unit !== 'DATE');
  const missing = numbers.filter((item) => item.state !== 'KNOWN').length;
  if (numbers.length > 0) {
    steps.push(
      missing === 0
        ? `Used ${numbers.length} measured numbers, all known.`
        : `Used ${numbers.length} numbers; ${missing} ${missing === 1 ? 'is' : 'are'} unknown or only partly known, so ${missing === 1 ? 'it is' : 'they are'} shown as such and not guessed.`,
    );
  }
  for (const limitation of draft.limitations) steps.push(`Limit: ${limitation.message}`);
  return { summary: descriptor.description, steps };
}
