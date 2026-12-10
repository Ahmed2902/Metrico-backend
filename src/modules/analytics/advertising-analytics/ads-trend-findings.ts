/**
 * Ad-channel history findings (AHM-247). Pure: weekly numbers per channel go in, rule drafts come out.
 *
 * The other ad rules compare this period with the one before. These read four full weeks and fire only when a
 * channel got worse every week, so a single bad week or a lucky good one cannot raise them. The numbers are what the
 * ad platform reports (not Shopify truth), and a week with a missing figure is Unknown and breaks the run.
 */
import { unknownMoney, type RecommendationDraft } from '../../intelligence/index.js';

export const ADS_TREND_RULE_VERSION = '1';
export const ADS_TREND_WEEKS = 4;
const MIN_WEEK_SPEND = 1;
const MIN_ROAS_DROP = 0.2;
const MIN_CPA_RISE = 0.25;

export interface AdsTrendWeek {
  from: string;
  to: string;
  spend: number;
  /** Provider-reported purchase value. Null when the platform did not report it for the whole week. */
  purchaseValue: number | null;
  purchases: number | null;
}

export interface AdsTrendChannel {
  provider: 'META' | 'TIKTOK' | 'GOOGLE_ADS';
  currency: string;
  /** Oldest first, one entry per full week. */
  weeks: AdsTrendWeek[];
}

const LABELS: Record<AdsTrendChannel['provider'], string> = { META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google' };
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const day = (date: string, end = false) => new Date(`${date}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);

function steps(series: number[], worse: 'UP' | 'DOWN'): number {
  let count = 0;
  for (let i = 1; i < series.length; i++) {
    const delta = series[i]! - series[i - 1]!;
    if (worse === 'UP' ? delta > 0 : delta < 0) count++;
  }
  return count;
}

export function adsTrendDrafts(input: { channels: AdsTrendChannel[] }): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  for (const channel of input.channels) {
    const weeks = channel.weeks.slice(-ADS_TREND_WEEKS);
    if (weeks.length < ADS_TREND_WEEKS || weeks.some((w) => w.spend < MIN_WEEK_SPEND)) continue;
    const label = LABELS[channel.provider];
    const first = weeks[0]!;
    const last = weeks[weeks.length - 1]!;
    const base = {
      ruleVersion: ADS_TREND_RULE_VERSION,
      category: 'PAID_MEDIA_EFFICIENCY' as const,
      entityType: 'STORE' as const,
      entityId: null,
      externalEntityId: channel.provider,
      entityName: `${label} ads`,
      attributionPrecision: 'PROVIDER_REPORTED' as const,
      observationStart: day(first.from),
      observationEnd: day(last.to, true),
      comparisonStart: null,
      comparisonEnd: null,
      evidenceQuality: 'MEDIUM' as const,
      limitations: [{ code: 'PROVIDER_REPORTED', message: 'Purchases and purchase value are what the ad platform reports, not Shopify orders.' }],
    };
    const weekEvidence = (leaf: string, values: number[]) =>
      Object.fromEntries(weeks.map((w, i) => [`ending_${w.to.replace(/-/g, '_')}`, { [leaf]: round(values[i]!, 4), spend: round(w.spend, 2) }]));

    const roas = weeks.map((w) => (w.purchaseValue === null ? null : w.purchaseValue / w.spend));
    if (roas.every((v): v is number => v !== null)) {
      const drop = roas[0]! > 0 ? 1 - roas[roas.length - 1]! / roas[0]! : 0;
      if (steps(roas, 'DOWN') === ADS_TREND_WEEKS - 1 && drop >= MIN_ROAS_DROP) {
        drafts.push({
          ...base,
          ruleId: 'ads_roas_sustained_decline',
          severity: drop >= 0.4 ? 'HIGH' : 'MEDIUM',
          title: `${label} return on ad spend has fallen every week`,
          summary: `${label} ROAS went from ${round(roas[0]!, 2)} to ${round(roas[roas.length - 1]!, 2)} over ${weeks.length} weeks (down ${Math.round(drop * 100)}%), lower every week, as reported by the platform.`,
          suggestedAction: `Hold ${label} budgets where they are and cut the campaigns on the Ads page that return less than break-even: platform-reported ROAS fell from ${round(roas[0]!, 2)} to ${round(roas[roas.length - 1]!, 2)}, about ${Math.round(weeks[weeks.length - 1]!.spend * (roas[0]! - roas[roas.length - 1]!))} ${channel.currency} a week less reported revenue on last week's spend.`,
          decision: { action: 'HOLD', target: { type: 'AD_ACCOUNT', id: null, name: label }, moneyAtStake: unknownMoney('The platform reports revenue, not profit, and Metrico does not credit it. Profit at stake is worked out per campaign on the Ads page.'), because: [{ domain: 'ADS', summary: `${label} ROAS fell every week for ${weeks.length} weeks.`, evidenceKeys: ['firstWeek.roas', 'latestWeek.roas', 'movement.totalDropShare'] }], reviewAfterDays: 7 },
          impactScore: clamp01(drop / 0.5),
          confidenceScore: 0.75,
          urgencyScore: drop >= 0.4 ? 0.7 : 0.5,
          evidence: {
            currency: channel.currency,
            source: 'ADVERTISING_DAILY_FACTS',
            weeksCompared: weeks.length,
            firstWeek: { roas: round(roas[0]!, 4) },
            latestWeek: { roas: round(roas[roas.length - 1]!, 4) },
            movement: { totalDropShare: round(drop, 4), worseWeeks: ADS_TREND_WEEKS - 1 },
            weeks: weekEvidence('roas', roas as number[]),
          },
        });
      }
    }

    const cpa = weeks.map((w) => (w.purchases === null || w.purchases <= 0 ? null : w.spend / w.purchases));
    if (cpa.every((v): v is number => v !== null)) {
      const rise = cpa[0]! > 0 ? cpa[cpa.length - 1]! / cpa[0]! - 1 : 0;
      if (steps(cpa, 'UP') === ADS_TREND_WEEKS - 1 && rise >= MIN_CPA_RISE) {
        drafts.push({
          ...base,
          ruleId: 'ads_cost_per_purchase_sustained_rise',
          severity: rise >= 0.5 ? 'HIGH' : 'MEDIUM',
          title: `${label} cost per purchase has risen every week`,
          summary: `Each ${label} purchase cost ${round(cpa[0]!, 2)} four weeks ago and ${round(cpa[cpa.length - 1]!, 2)} last week (up ${Math.round(rise * 100)}%), higher every week, as reported by the platform.`,
          suggestedAction: `Hold ${label} budgets where they are and replace the creatives that have run longest: cost per purchase rose from ${round(cpa[0]!, 2)} to ${round(cpa[cpa.length - 1]!, 2)} ${channel.currency}, about ${Math.round((cpa[cpa.length - 1]! - cpa[0]!) * (weeks[weeks.length - 1]!.purchases ?? 0))} ${channel.currency} a week more for last week's purchases.`,
          decision: { action: 'HOLD', target: { type: 'AD_ACCOUNT', id: null, name: label }, moneyAtStake: unknownMoney('The extra cost per purchase is platform-reported and says nothing about margin. Profit at stake is worked out per campaign on the Ads page.'), because: [{ domain: 'ADS', summary: `${label} cost per purchase rose every week for ${weeks.length} weeks.`, evidenceKeys: ['firstWeek.cpa', 'latestWeek.cpa', 'movement.totalRiseShare'] }], reviewAfterDays: 7 },
          impactScore: clamp01(rise / 0.75),
          confidenceScore: 0.75,
          urgencyScore: rise >= 0.5 ? 0.7 : 0.5,
          evidence: {
            currency: channel.currency,
            source: 'ADVERTISING_DAILY_FACTS',
            weeksCompared: weeks.length,
            firstWeek: { cpa: round(cpa[0]!, 4) },
            latestWeek: { cpa: round(cpa[cpa.length - 1]!, 4) },
            movement: { totalRiseShare: round(rise, 4), worseWeeks: ADS_TREND_WEEKS - 1 },
            weeks: weekEvidence('cpa', cpa as number[]),
          },
        });
      }
    }
  }
  return drafts;
}
