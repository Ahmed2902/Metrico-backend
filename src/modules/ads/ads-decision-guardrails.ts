import type { RecommendationDraft } from '../intelligence/index.js';
import { CHANNEL_LIMITS, type GuardrailLimits } from '../business-performance/index.js';
import { ADS_DECISION_CONFIG } from './ads-decision.config.js';
import type { CampaignDecisionInput } from './ads-decisions.js';

/** A SCALE that would break a limit keeps this share of its impact and urgency, so it ranks under decisions that break none. */
export const GUARDRAIL_RANK_FACTOR = 0.5;

/** Ad spend a day over the current week, in the store currency. */
export interface DailySpend {
  total: number;
  byProvider: Record<string, number>;
}

const round = (value: number) => Math.round(value);

/**
 * Checks a SCALE decision against the merchant's own limits (AHM-292). Pure. A raise that would push daily spend over the
 * total or the channel limit, or one campaign over its share, says so and ranks lower. It is never dropped: the merchant
 * may prefer to move budget from another campaign. Every other decision, and every unset limit, passes through unchanged.
 */
export function applyGuardrailLimits(draft: RecommendationDraft, input: CampaignDecisionInput, limits: GuardrailLimits, spend: DailySpend): RecommendationDraft {
  if (draft.decision?.action !== 'SCALE') return draft;
  const raiseShare = Number((draft.evidence as Record<string, unknown>).raiseShare);
  if (!Number.isFinite(raiseShare) || raiseShare <= 0) return draft;
  const campaignDaily = input.current.spend / ADS_DECISION_CONFIG.windowDays;
  // The raise is on what the campaign really spends, the same basis the money at stake uses.
  const added = campaignDaily * raiseShare;
  const currency = input.storeCurrency;
  const total = spend.total + added;
  const broken: Array<{ code: string; message: string }> = [];

  if (limits.maxDailyAdSpend !== null && total > limits.maxDailyAdSpend) {
    broken.push({ code: 'GUARDRAIL_DAILY_SPEND', message: `This raise would take ad spend to about ${round(total)} ${currency} a day, over your limit of ${limits.maxDailyAdSpend} ${currency}.` });
  }
  const channel = CHANNEL_LIMITS.find((c) => c.channel === input.provider);
  const channelLimit = channel ? limits[channel.limit] : null;
  const channelDaily = (spend.byProvider[input.provider] ?? 0) + added;
  if (channel && channelLimit !== null && channelDaily > channelLimit) {
    broken.push({ code: 'GUARDRAIL_CHANNEL_SPEND', message: `This raise would take ${channel.label} spend to about ${round(channelDaily)} ${currency} a day, over your limit of ${channelLimit} ${currency}.` });
  }
  const share = total > 0 ? ((campaignDaily + added) / total) * 100 : 0;
  if (limits.maxCampaignSpendSharePercent !== null && share > limits.maxCampaignSpendSharePercent) {
    broken.push({ code: 'GUARDRAIL_CAMPAIGN_SHARE', message: `This raise would put about ${round(share)}% of your ad spend on this campaign, over your limit of ${limits.maxCampaignSpendSharePercent}%.` });
  }
  if (broken.length === 0) return draft;
  return {
    ...draft,
    impactScore: draft.impactScore * GUARDRAIL_RANK_FACTOR,
    urgencyScore: draft.urgencyScore * GUARDRAIL_RANK_FACTOR,
    summary: `${draft.summary} ${broken.map((b) => b.message).join(' ')}`,
    suggestedAction: `${draft.suggestedAction} To stay within your limits, take the same amount off a weaker campaign first.`,
    limitations: [...draft.limitations, ...broken],
  };
}
