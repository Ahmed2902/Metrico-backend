/**
 * The per-creative read (AHM-259, project 12). Pure: one creative's weekly facts go in, one read comes out, and the creative
 * rules and the Creative screen both read it.
 *
 * Platform numbers only. There is no frame analysis and no AI here, so a creative's "hook" is the platform's own checkpoint
 * (3-second plays on Meta, 2-second views on TikTok) and the curve is the platform's own quartiles. When the video length is
 * known the quartiles are translated into seconds; when it is not, they stay as shares of the video and the seconds are Unknown.
 *
 * A number the platform did not report stays null, never 0. A creative with too few impressions or plays gets evidence LOW,
 * and no rule judges it.
 */
import {
  MIN_IMPRESSIONS_FOR_RATES,
  MIN_VIDEO_PLAYS,
  per,
  ratio,
  round,
  videoAnalysis,
  type AdFacts,
  type AnalysisProvider,
  type RetentionStage,
} from './creative-analysis.js';

export const CREATIVE_WEEKS = 4;
/** Said on every creative finding and every video read: the quartiles are checkpoints, not a second-by-second view. */
export const CHECKPOINT_LIMIT = 'Based on checkpoints the platform reports, not a second-by-second view.';
/** A creative younger than this has not had time to settle, so its read is at most MEDIUM evidence. */
export const MIN_SETTLED_AGE_DAYS = 7;

export interface CreativeReadInput {
  creativeId: string;
  provider: AnalysisProvider;
  name: string | null;
  title: string | null;
  thumbnailUrl: string | null;
  imageUrl: string | null;
  hasVideo: boolean;
  /** Seconds, from the platform's video record. Null when the platform was not asked or did not answer. */
  videoLengthSeconds: number | null;
  /** Days since the platform created it (or the first day it spent, when that is unknown). Null when neither is known. */
  ageDays: number | null;
  /** The one product the creative's ads are confirmed to sell, or null (none, or more than one). */
  productId: string | null;
  objective: string | null;
  adIds: string[];
  campaignIds: string[];
  currency: string | null;
  /** First-party orders credited to the creative's ads in the current week, null where Metrico has no first-party attribution. */
  creditedOrders: number | null;
  /** Oldest week first, the last entry is the current week. */
  weekStarts: string[];
  weeks: AdFacts[];
}

export type EvidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export interface CurvePoint {
  /** Share of the video: 0.25, 0.5, 0.75, 0.95 or 1. */
  at: number;
  /** Share of plays that reached it. */
  reachedRate: number | null;
  /** Seconds into the video, null when the length is not known. */
  atSeconds: number | null;
}

export interface CreativeWeek {
  weekStart: string;
  spend: number;
  impressions: number;
  plays: number | null;
  ctr: number | null;
  cpm: number | null;
  frequency: number | null;
  hookRate: number | null;
  holdRate: number | null;
}

export interface CreativeReadModel {
  creativeId: string;
  provider: AnalysisProvider;
  media: 'VIDEO' | 'IMAGE';
  name: string | null;
  title: string | null;
  thumbnailUrl: string | null;
  imageUrl: string | null;
  productId: string | null;
  objective: string | null;
  adIds: string[];
  campaignIds: string[];
  currency: string | null;
  ageDays: number | null;
  current: {
    spend: number;
    /** Share of the platform's creative spend this week, in the same currency. */
    spendShare: number | null;
    impressions: number;
    ctr: number | null;
    cpm: number | null;
    frequency: number | null;
    platformPurchases: number | null;
    creditedOrders: number | null;
  };
  video: null | {
    state: 'KNOWN' | 'INSUFFICIENT_SAMPLE' | 'NO_VIDEO_DATA';
    reason: string | null;
    plays: number | null;
    hookSeconds: number | null;
    hookRate: number | null;
    holdLabel: string | null;
    holdRate: number | null;
    lengthSeconds: number | null;
    averageWatchSeconds: number | null;
    /** Average watch time as a share of the video length. Null when either is unknown. */
    averageWatchShare: number | null;
    curve: CurvePoint[];
    largestDrop: null | { stage: RetentionStage; rate: number; fromSeconds: number | null; toSeconds: number | null };
  };
  series: CreativeWeek[];
  evidence: { level: EvidenceLevel; limits: string[] };
}

const STAGE_SPAN: Record<RetentionStage, [number, number]> = {
  START_TO_25: [0, 0.25],
  P25_TO_50: [0.25, 0.5],
  P50_TO_75: [0.5, 0.75],
  P75_TO_95: [0.75, 0.95],
  P95_TO_100: [0.95, 1],
};

const seconds = (length: number | null, share: number) => (length === null ? null : round(length * share, 1));

function weekOf(input: CreativeReadInput, index: number): CreativeWeek {
  const facts = input.weeks[index]!;
  const video = input.hasVideo ? videoAnalysis(input.provider, facts) : null;
  const clicks = facts.linkClicks ?? facts.clicks;
  const enough = facts.impressions >= MIN_IMPRESSIONS_FOR_RATES;
  return {
    weekStart: input.weekStarts[index] ?? '',
    spend: round(facts.spend, 2),
    impressions: facts.impressions,
    plays: facts.video.plays,
    ctr: enough ? ratio(clicks, facts.impressions) : null,
    cpm: per(facts.spend, facts.impressions > 0 ? facts.impressions / 1000 : null),
    frequency: facts.frequency === null ? null : round(facts.frequency, 2),
    hookRate: video?.state === 'KNOWN' ? video.hook.rate : null,
    holdRate: video?.state === 'KNOWN' ? video.hold.rate : null,
  };
}

export function buildCreativeRead(input: CreativeReadInput): CreativeReadModel {
  const index = input.weeks.length - 1;
  const facts = input.weeks[index]!;
  const media = input.hasVideo || (facts.video.plays ?? 0) > 0 ? 'VIDEO' : 'IMAGE';
  const clicks = facts.linkClicks ?? facts.clicks;
  const enough = facts.impressions >= MIN_IMPRESSIONS_FOR_RATES;
  const analysis = media === 'VIDEO' ? videoAnalysis(input.provider, facts) : null;
  const length = input.videoLengthSeconds !== null && input.videoLengthSeconds > 0 ? input.videoLengthSeconds : null;

  let video: CreativeReadModel['video'] = null;
  if (analysis) {
    const base = analysis.retentionBase === 'IMPRESSIONS' ? facts.impressions : facts.video.plays;
    const curvePoints: Array<[number, number | null]> = [
      [0.25, facts.video.p25],
      [0.5, facts.video.p50],
      [0.75, facts.video.p75],
      [0.95, facts.video.p95],
      [1, facts.video.p100],
    ];
    const known = analysis.state === 'KNOWN';
    const drop = analysis.largestDrop;
    video = {
      state: analysis.state,
      reason: analysis.reason,
      plays: analysis.plays,
      hookSeconds: analysis.hook.seconds,
      hookRate: known ? analysis.hook.rate : null,
      holdLabel: analysis.hold.label,
      holdRate: known ? analysis.hold.rate : null,
      lengthSeconds: length,
      averageWatchSeconds: analysis.averageWatchSeconds,
      averageWatchShare: length !== null && analysis.averageWatchSeconds !== null ? round(Math.min(1, analysis.averageWatchSeconds / length), 3) : null,
      curve: known ? curvePoints.map(([at, count]) => ({ at, reachedRate: ratio(count, base), atSeconds: seconds(length, at) })) : [],
      largestDrop: drop ? { stage: drop.stage, rate: drop.rate, fromSeconds: seconds(length, STAGE_SPAN[drop.stage][0]), toSeconds: seconds(length, STAGE_SPAN[drop.stage][1]) } : null,
    };
  }

  const limits: string[] = [];
  let level: EvidenceLevel = 'HIGH';
  const lower = (to: EvidenceLevel) => {
    if (to === 'LOW' || level === 'HIGH') level = to;
  };
  if (!enough) {
    lower('LOW');
    limits.push(`Fewer than ${MIN_IMPRESSIONS_FOR_RATES} impressions this week, so no rate is judged.`);
  }
  if (media === 'VIDEO') {
    limits.push(CHECKPOINT_LIMIT);
    if (analysis?.state === 'INSUFFICIENT_SAMPLE') {
      lower('LOW');
      limits.push(`Fewer than ${MIN_VIDEO_PLAYS} plays this week, not enough views to judge the video.`);
    } else if (analysis?.state === 'NO_VIDEO_DATA') {
      lower('LOW');
      limits.push('The platform reported no video metrics for this creative.');
    } else if (analysis?.reason) {
      lower('MEDIUM');
      limits.push(analysis.reason);
    }
    if (length === null) {
      lower('MEDIUM');
      limits.push('The video length is not known, so the checkpoints are shown as shares of the video, not seconds.');
    }
  }
  if (input.ageDays === null) {
    lower('MEDIUM');
    limits.push('Metrico does not know how old this creative is.');
  } else if (input.ageDays < MIN_SETTLED_AGE_DAYS) {
    lower('MEDIUM');
    limits.push(`The creative is ${input.ageDays} days old, still inside its first week.`);
  }

  return {
    creativeId: input.creativeId,
    provider: input.provider,
    media,
    name: input.name,
    title: input.title,
    thumbnailUrl: input.thumbnailUrl,
    imageUrl: input.imageUrl,
    productId: input.productId,
    objective: input.objective,
    adIds: input.adIds,
    campaignIds: input.campaignIds,
    currency: input.currency,
    ageDays: input.ageDays,
    current: {
      spend: round(facts.spend, 2),
      spendShare: null,
      impressions: facts.impressions,
      ctr: enough ? ratio(clicks, facts.impressions) : null,
      cpm: per(facts.spend, facts.impressions > 0 ? facts.impressions / 1000 : null),
      frequency: facts.frequency === null ? null : round(facts.frequency, 2),
      platformPurchases: facts.purchases,
      creditedOrders: input.creditedOrders,
    },
    video,
    series: input.weeks.map((_, i) => weekOf(input, i)),
    evidence: { level, limits },
  };
}

/** Builds every creative's read and fills in each one's share of its platform's spend (same currency only). */
export function buildCreativeReads(inputs: CreativeReadInput[]): CreativeReadModel[] {
  const reads = inputs.map(buildCreativeRead);
  const totals = new Map<string, number>();
  for (const read of reads) {
    const key = `${read.provider}:${read.currency ?? ''}`;
    totals.set(key, (totals.get(key) ?? 0) + read.current.spend);
  }
  for (const read of reads) {
    const total = totals.get(`${read.provider}:${read.currency ?? ''}`) ?? 0;
    read.current.spendShare = total > 0 ? round(read.current.spend / total, 3) : null;
  }
  return reads.sort((a, b) => b.current.spend - a.current.spend || a.creativeId.localeCompare(b.creativeId));
}
