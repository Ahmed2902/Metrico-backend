import { createHash } from 'node:crypto';

import type { RecommendationDraft } from '../intelligence.types.js';

/** The part of a rule result that says what it is about. Entity-less results fall back to their title, as occurrence keys do. */
export function subjectKey(draft: Pick<RecommendationDraft, 'entityType' | 'entityId' | 'externalEntityId' | 'title'>): string {
  return draft.entityId ?? draft.externalEntityId ?? (draft.entityType === 'STORE' ? '' : draft.title);
}

/**
 * Stable per store, rule and subject. The observation window and rule version are left out on purpose:
 * the same condition on the next day must update the same Finding.
 */
export function findingId(storeId: string, draft: Pick<RecommendationDraft, 'ruleId' | 'entityType' | 'entityId' | 'externalEntityId' | 'title'>): string {
  const hash = createHash('sha256').update([storeId, draft.ruleId, draft.entityType, subjectKey(draft)].join('\u001f')).digest('hex');
  return `fnd_${hash.slice(0, 32)}`;
}
