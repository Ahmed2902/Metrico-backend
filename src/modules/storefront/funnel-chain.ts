/**
 * Funnel diagnosis chain (AHM-260, project 12). Pure: the sessions each campaign brought and the campaign's own platform
 * numbers go in, the first broken stage and the decision it leads to come out.
 *
 * The chain runs in the order a shopper travels: ad (clicks per impression) → landing (sessions that reach a product) → cart
 * (product viewers who add to cart) → checkout (carts that start checkout) → purchase (checkouts that complete). A stage is
 * broken when its rate is well under what the store's other campaigns get at the same stage. Only the FIRST broken stage is
 * named, because later stages are starved by it. Nothing is guessed: too few sessions, too little linking, or no other
 * campaign to compare with means the stage is Unknown and no diagnosis is made.
 *
 * Why it matters: a campaign whose ad is fine but whose checkout is broken looks like a losing ad. Cutting it would fix
 * nothing, so the decision here (fix checkout, fix landing page) outranks the cut on the same campaign.
 */
import { moneyRange, unknownMoney, type DecisionDraft, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import type { CampaignDecisionInput } from '../ads/index.js';
import type { OrderEconomics } from './storefront.findings.js';

export const FUNNEL_CHAIN_RULE_VERSION = '1';

export const FUNNEL_CHAIN_CONFIG = {
  /** Complete days of sessions read. */
  windowDays: 14,
  /** A campaign needs this many sessions in the window before its funnel is judged. */
  minSessions: 200,
  /** The campaigns it is compared with need this many sessions together. */
  minOtherSessions: 400,
  /** A stage needs at least this many shoppers entering it, for the campaign and for the comparison. */
  minStageBase: 30,
  /** A stage whose rate is under this share of the comparison rate is broken. */
  brokenBelow: 0.6,
  /** Ad stage: the comparison campaigns need this many impressions together. */
  minOtherImpressions: 5_000,
  /** Share of paid sessions that carry a campaign id. Under this, the join is too thin to diagnose from. */
  minLinkedShare: 0.5,
  /** The low end of the amount is half of the estimate: sessions linked to a campaign understate its traffic and the newest orders may not be linked yet. */
  lowEndShare: 0.5,
  reviewAfterDays: 7,
} as const;

export type ChainStage = 'AD' | 'LANDING' | 'CART' | 'CHECKOUT' | 'PURCHASE';
export const CHAIN_ORDER: ChainStage[] = ['AD', 'LANDING', 'CART', 'CHECKOUT', 'PURCHASE'];

const STAGE_LABEL: Record<ChainStage, string> = {
  AD: 'Ad (clicks per impression)',
  LANDING: 'Landing page (sessions that reach a product)',
  CART: 'Cart (product viewers who add to cart)',
  CHECKOUT: 'Checkout start (carts that start checkout)',
  PURCHASE: 'Purchase (checkouts that complete)',
};

export interface CampaignFunnelRow {
  provider: 'META' | 'TIKTOK';
  campaignExternalId: string;
  sessions: number;
  productViewSessions: number;
  addToCartSessions: number;
  checkoutStartedSessions: number;
  /** Sessions where the pixel saw checkout complete. Independent of order linking, so a late link does not look like a lost purchase. */
  checkoutCompletedSessions: number;
}

export interface CampaignFunnelRead {
  rows: CampaignFunnelRow[];
  /** Sessions whose first touch was a paid click, and how many of those carry a campaign id. */
  paidSessions: number;
  campaignSessions: number;
}

export interface ChainStep {
  stage: ChainStage;
  label: string;
  status: 'OK' | 'BROKEN' | 'UNKNOWN';
  /** Shoppers entering the stage (for the ad: impressions). */
  entered: number | null;
  /** Of those, how many moved on (for the ad: clicks). */
  moved: number | null;
  rate: number | null;
  /** The same rate for the store's other campaigns, pooled. */
  reference: number | null;
  why: string | null;
}

export interface CampaignChain {
  campaignId: string;
  name: string;
  provider: CampaignDecisionInput['provider'];
  sessions: number;
  steps: ChainStep[];
  /** The first stage that is broken, or null. */
  firstBroken: ChainStage | null;
  /** True when the ad stage could be read and was fine. */
  adHealthy: boolean;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const pct = (value: number) => `${Math.round(value * 1000) / 10}%`;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const WEEK = 7;

type Counts = Omit<CampaignFunnelRow, 'provider' | 'campaignExternalId'>;
const zero = (): Counts => ({ sessions: 0, productViewSessions: 0, addToCartSessions: 0, checkoutStartedSessions: 0, checkoutCompletedSessions: 0 });
const add = (into: Counts, row: Counts) => {
  into.sessions += row.sessions;
  into.productViewSessions += row.productViewSessions;
  into.addToCartSessions += row.addToCartSessions;
  into.checkoutStartedSessions += row.checkoutStartedSessions;
  into.checkoutCompletedSessions += row.checkoutCompletedSessions;
  return into;
};

/** [entered, moved] for each shopper stage. */
const SHOPPER_STAGES: Array<{ stage: Exclude<ChainStage, 'AD'>; entered: (c: Counts) => number; moved: (c: Counts) => number }> = [
  { stage: 'LANDING', entered: (c) => c.sessions, moved: (c) => c.productViewSessions },
  { stage: 'CART', entered: (c) => c.productViewSessions, moved: (c) => c.addToCartSessions },
  { stage: 'CHECKOUT', entered: (c) => c.addToCartSessions, moved: (c) => c.checkoutStartedSessions },
  { stage: 'PURCHASE', entered: (c) => c.checkoutStartedSessions, moved: (c) => c.checkoutCompletedSessions },
];

const keyOf = (provider: string, externalId: string) => `${provider}:${externalId}`;

export interface ChainInput {
  campaigns: CampaignDecisionInput[];
  funnel: CampaignFunnelRead;
}

/** The chain of every campaign that has enough sessions and a comparison. Campaigns that cannot be judged are left out. */
export function buildChains(input: ChainInput, config = FUNNEL_CHAIN_CONFIG): CampaignChain[] {
  const { funnel, campaigns } = input;
  if (funnel.paidSessions <= 0 || funnel.campaignSessions / funnel.paidSessions < config.minLinkedShare) return [];

  const byKey = new Map<string, CampaignFunnelRow>(funnel.rows.map((row) => [keyOf(row.provider, row.campaignExternalId), row]));
  const known = campaigns.filter((c) => byKey.has(keyOf(c.provider === 'META' ? 'META' : 'TIKTOK', c.providerEntityId)) && (c.provider === 'META' || c.provider === 'TIKTOK'));
  const pooled = zero();
  for (const row of funnel.rows) add(pooled, row);

  const chains: CampaignChain[] = [];
  for (const campaign of known) {
    const own = byKey.get(keyOf(campaign.provider, campaign.providerEntityId))!;
    if (own.sessions < config.minSessions || campaign.current.spend <= 0) continue;
    const others: Counts = {
      sessions: pooled.sessions - own.sessions,
      productViewSessions: pooled.productViewSessions - own.productViewSessions,
      addToCartSessions: pooled.addToCartSessions - own.addToCartSessions,
      checkoutStartedSessions: pooled.checkoutStartedSessions - own.checkoutStartedSessions,
      checkoutCompletedSessions: pooled.checkoutCompletedSessions - own.checkoutCompletedSessions,
    };
    if (others.sessions < config.minOtherSessions) continue;

    const steps: ChainStep[] = [adStep(campaign, campaigns, config)];
    for (const { stage, entered, moved } of SHOPPER_STAGES) {
      const base = entered(own);
      const refBase = entered(others);
      const rate = base > 0 ? moved(own) / base : null;
      const reference = refBase > 0 ? moved(others) / refBase : null;
      if (base < config.minStageBase || refBase < config.minStageBase || rate === null || reference === null || reference <= 0) {
        steps.push({ stage, label: STAGE_LABEL[stage], status: 'UNKNOWN', entered: base, moved: moved(own), rate: rate === null ? null : round(rate), reference: reference === null ? null : round(reference), why: base < config.minStageBase ? `Only ${base} shoppers reached this stage, too few to judge.` : 'The store’s other campaigns do not have enough shoppers at this stage to compare with.' });
        continue;
      }
      const broken = rate < reference * config.brokenBelow;
      steps.push({ stage, label: STAGE_LABEL[stage], status: broken ? 'BROKEN' : 'OK', entered: base, moved: moved(own), rate: round(rate), reference: round(reference), why: broken ? `${pct(rate)} here against ${pct(reference)} for the store’s other campaigns.` : null });
    }
    // The first broken stage wins; later stages are starved by it, so their own numbers say little.
    const first = steps.find((s) => s.status === 'BROKEN') ?? null;
    chains.push({
      campaignId: campaign.id,
      name: campaign.name,
      provider: campaign.provider,
      sessions: own.sessions,
      steps,
      firstBroken: first?.stage ?? null,
      adHealthy: steps[0]!.status === 'OK',
    });
  }
  return chains;
}

function adStep(campaign: CampaignDecisionInput, all: CampaignDecisionInput[], config: typeof FUNNEL_CHAIN_CONFIG): ChainStep {
  const unknown = (why: string): ChainStep => ({ stage: 'AD', label: STAGE_LABEL.AD, status: 'UNKNOWN', entered: campaign.current.impressions || null, moved: campaign.current.clicks ?? null, rate: null, reference: null, why });
  const clicks = campaign.current.clicks ?? null;
  if (clicks === null) return unknown('The platform did not report clicks for this campaign.');
  if (campaign.current.impressions < 1_000) return unknown('Too few impressions to judge the ad.');
  const peers = all.filter((c) => c.id !== campaign.id && c.provider === campaign.provider && c.current.clicks !== null && c.current.clicks !== undefined);
  const peerImpressions = peers.reduce((s, c) => s + c.current.impressions, 0);
  const peerClicks = peers.reduce((s, c) => s + (c.current.clicks ?? 0), 0);
  if (peerImpressions < config.minOtherImpressions) return unknown('No other campaign on this platform has enough impressions to compare with.');
  const rate = clicks / campaign.current.impressions;
  const reference = peerClicks / peerImpressions;
  if (reference <= 0) return unknown('The other campaigns on this platform have no clicks to compare with.');
  const broken = rate < reference * config.brokenBelow;
  return { stage: 'AD', label: STAGE_LABEL.AD, status: broken ? 'BROKEN' : 'OK', entered: campaign.current.impressions, moved: clicks, rate: round(rate), reference: round(reference), why: broken ? `${pct(rate)} of impressions are clicked here against ${pct(reference)} on your other ${campaign.provider === 'META' ? 'Meta' : 'TikTok'} campaigns.` : null };
}

const LINK_LIMIT: RecommendationLimitation = { code: 'CAMPAIGN_SESSIONS_ONLY', message: 'Only sessions the pixel could tie to this campaign are counted. Clicks that arrived without a campaign id, or without measurement permission, are not in these numbers.' };
const OBSERVED: RecommendationLimitation = { code: 'OBSERVED_NOT_CAUSAL', message: 'Observed pixel behaviour shows where shoppers leave, not why they leave.' };
const COMPARISON: RecommendationLimitation = { code: 'COMPARED_WITH_YOUR_OTHER_CAMPAIGNS', message: 'A stage is called broken when it is far below your other campaigns at the same stage. If all your campaigns share the same problem, this comparison cannot see it.' };

const ACTION_OF: Record<ChainStage, DecisionDraft['action']> = { AD: 'FIX_CREATIVE', LANDING: 'FIX_LANDING', CART: 'FIX_LANDING', CHECKOUT: 'FIX_CHECKOUT', PURCHASE: 'FIX_CHECKOUT' };
const TITLE_OF: Record<ChainStage, (name: string) => string> = {
  AD: (n) => `The ad is where shoppers are lost on ${n}`,
  LANDING: (n) => `The landing page loses shoppers from ${n}`,
  CART: (n) => `Shoppers from ${n} look but do not add to cart`,
  CHECKOUT: (n) => `Shoppers from ${n} fill a cart and do not start checkout`,
  PURCHASE: (n) => `Shoppers from ${n} start checkout and do not buy`,
};
const FIX_OF: Record<ChainStage, string> = {
  AD: 'Change the ad itself: its hook, picture or offer.',
  LANDING: 'Open the page this campaign sends people to on a phone and make it show the advertised product straight away: load speed, a matching headline and price, the product above the fold.',
  CART: 'Look at the product page this campaign lands on: price against the ad, shipping and cash on delivery wording, reviews, size or variant choice, and the add to cart button.',
  CHECKOUT: 'Place a test order from this campaign’s link: shipping cost shown late, a required account, a broken payment method or a discount that does not apply stop carts here.',
  PURCHASE: 'Place a test order from this campaign’s link all the way to payment: payment methods, shipping options, a required account or a failing code stop shoppers at the last step.',
};

export interface ChainDraftContext {
  economics: OrderEconomics | null;
  window: { start: Date; end: Date; days: number };
  /** The ad decisions on the same store, so the draft can say what it replaces. */
  now: Date;
}

/** Turns each campaign's chain into one decision for its first broken stage. A campaign with no broken stage gets no draft. */
export function chainDrafts(chains: CampaignChain[], campaigns: CampaignDecisionInput[], context: ChainDraftContext, config = FUNNEL_CHAIN_CONFIG): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  for (const chain of chains) {
    if (!chain.firstBroken) continue;
    const campaign = campaigns.find((c) => c.id === chain.campaignId);
    if (!campaign) continue;
    const stage = chain.firstBroken;
    // The ad itself is the creative rules' to judge (they know the hook, hold and fatigue). The chain still reports it as the first
    // broken stage, but raises no second decision about the same ad.
    if (stage === 'AD') continue;
    const step = chain.steps.find((s) => s.stage === stage)!;
    const ad = chain.steps[0]!;
    const action = ACTION_OF[stage];
    const ruleId = (stage === 'CHECKOUT' || stage === 'PURCHASE') && chain.adHealthy ? 'funnel_ad_healthy_checkout_broken' : 'funnel_first_broken_stage';

    const adSentence = ad.status === 'OK' && ad.rate !== null && ad.reference !== null ? `The ad is fine: ${pct(ad.rate)} of impressions are clicked, against ${pct(ad.reference)} on your other ${campaign.provider === 'META' ? 'Meta' : 'TikTok'} campaigns.` : null;
    const stageSentence = `${step.label.split(' (')[0]}: ${pct(step.rate ?? 0)} of ${step.entered} shoppers moved on, against ${pct(step.reference ?? 0)} for your other campaigns.`;
    const dontCut = adSentence ? ' Cutting the budget would not fix it.' : '';

    // Priced as the extra orders a week this campaign would bring if only this stage matched the others.
    const own = chain.steps.filter((s) => s.stage !== 'AD');
    const endToEnd = own.every((s) => s.rate !== null) ? own.reduce((p, s) => p * (s.rate ?? 0), 1) : null;
    const fixedEnd = endToEnd !== null && step.rate && step.reference ? endToEnd * (step.reference / step.rate) : null;
    const lostPerWeek = endToEnd !== null && fixedEnd !== null ? ((fixedEnd - endToEnd) * chain.sessions * WEEK) / config.windowDays : null;
    const money = priceLost(context.economics, lostPerWeek, campaign.storeCurrency, `${chain.sessions} sessions in ${config.windowDays} days ≈ ${Math.round((chain.sessions * WEEK) / config.windowDays)} a week, with this stage at ${pct(step.reference ?? 0)} instead of ${pct(step.rate ?? 0)}`, config.lowEndShare);

    const because: DecisionDraft['because'] = [{ domain: 'FUNNEL', summary: stageSentence, evidenceKeys: [`steps.${stage}.rate`, `steps.${stage}.reference`, `steps.${stage}.entered`] }];
    if (adSentence) because!.push({ domain: 'ADS', summary: adSentence, evidenceKeys: ['steps.AD.rate', 'steps.AD.reference'] });

    drafts.push({
      ruleId,
      ruleVersion: FUNNEL_CHAIN_RULE_VERSION,
      category: 'STOREFRONT_FUNNEL',
      entityType: 'CAMPAIGN',
      entityId: campaign.id,
      externalEntityId: campaign.providerEntityId,
      entityName: campaign.name,
      attributionPrecision: 'FIRST_PARTY_OBSERVED',
      severity: (campaign.spendShare ?? 0) >= 0.2 ? 'HIGH' : 'MEDIUM',
      title: TITLE_OF[stage](campaign.name),
      summary: `${stageSentence}${adSentence ? ` ${adSentence}` : ''}${dontCut}`,
      suggestedAction: `${FIX_OF[stage]}${dontCut}`,
      decision: {
        action,
        target: { type: 'CAMPAIGN', id: campaign.id, name: campaign.name },
        moneyAtStake: money,
        because,
        reviewAfterDays: config.reviewAfterDays,
      },
      impactScore: clamp01((campaign.spendShare ?? 0.1) * 2),
      confidenceScore: 0.65,
      urgencyScore: 0.6,
      evidenceQuality: chain.sessions >= 1_000 ? 'HIGH' : 'MEDIUM',
      limitations: [OBSERVED, COMPARISON, LINK_LIMIT],
      observationStart: context.window.start,
      observationEnd: context.window.end,
      comparisonStart: null,
      comparisonEnd: null,
      evidence: {
        source: 'STOREFRONT_FUNNEL',
        firstBrokenStage: stage,
        sessions: chain.sessions,
        windowDays: config.windowDays,
        steps: Object.fromEntries(chain.steps.map((s) => [s.stage, { status: s.status, entered: s.entered, moved: s.moved, rate: s.rate, reference: s.reference }])),
      },
    });
  }
  return drafts;
}

function priceLost(economics: OrderEconomics | null, lostOrdersPerWeek: number | null, storeCurrency: string, how: string, lowEndShare: number): NonNullable<DecisionDraft['moneyAtStake']> {
  if (lostOrdersPerWeek === null) return unknownMoney('The orders this campaign loses at the ad stage are not priced: its sessions say nothing about people who never clicked.');
  if (!economics) return unknownMoney('What one order leaves after its costs is not known yet, so the lost orders cannot be priced. Fill in your product costs.');
  if (economics.contributionPerOrder <= 0) return unknownMoney('Orders currently leave nothing after product cost, shipping and fees, so lost orders cannot be priced.');
  if (economics.currency !== storeCurrency) return unknownMoney('The campaign and the store use different currencies, so the lost orders are not priced.');
  const expected = Math.round(lostOrdersPerWeek * economics.contributionPerOrder);
  return moneyRange({
    low: Math.round(expected * lowEndShare),
    expected,
    high: expected,
    currency: economics.currency,
    horizonDays: WEEK,
    partial: economics.state === 'PARTIAL',
    basis: `${lostOrdersPerWeek.toFixed(1)} extra orders a week (${how}) × ${Math.round(economics.contributionPerOrder)} ${economics.currency} left per order after product cost, shipping and fees. The low end is half of that: only sessions tied to this campaign are counted.`,
  });
}
