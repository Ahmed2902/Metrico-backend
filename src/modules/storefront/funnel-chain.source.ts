import { loadCampaignDecisionInputs, type CampaignDecisionInputs } from '../ads/index.js';
import { moneyService, type MoneyService } from '../business-performance/index.js';
import type { FindingDraftSource } from '../intelligence/index.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { FUNNEL_CHAIN_CONFIG, buildChains, chainDrafts, type CampaignChain, type CampaignFunnelRead } from './funnel-chain.js';
import { orderEconomics } from './order-economics.js';
import { StorefrontRepository } from './storefront.repository.js';

interface Deps {
  repository: Pick<StorefrontRepository, 'storeSettings' | 'campaignFunnel'>;
  money: Pick<MoneyService, 'read'>;
  load: (storeId: string, now: Date) => Promise<CampaignDecisionInputs | null>;
}

export interface CampaignChainRead {
  range: { from: string; to: string; days: number };
  /** Share of the paid sessions the pixel could tie to a campaign. Under the minimum, no chain is judged. */
  linkedShare: number | null;
  paidSessions: number;
  campaignSessions: number;
  chains: CampaignChain[];
}

/** Reads the last complete days of sessions per campaign and works out every campaign's chain. */
export async function loadCampaignChains(storeId: string, now: Date, deps: Partial<Deps> = {}): Promise<{ read: CampaignChainRead; inputs: CampaignDecisionInputs | null; funnel: CampaignFunnelRead; window: { start: Date; end: Date } } | null> {
  const repository = deps.repository ?? new StorefrontRepository();
  const store = await repository.storeSettings(storeId);
  if (!store) return null;
  const days = FUNNEL_CHAIN_CONFIG.windowDays;
  const to = addDateDays(storeDate(now, store.ianaTimezone), -1);
  const from = addDateDays(to, -(days - 1));
  const window = dateWindow(from, to, store.ianaTimezone);
  const [funnel, inputs] = await Promise.all([
    repository.campaignFunnel(storeId, window.instantFrom, window.instantTo),
    (deps.load ?? ((id, at) => loadCampaignDecisionInputs(id, at)))(storeId, now),
  ]);
  const chains = inputs ? buildChains({ campaigns: inputs.inputs, funnel }) : [];
  return {
    read: { range: { from, to, days }, linkedShare: funnel.paidSessions > 0 ? Math.round((funnel.campaignSessions / funnel.paidSessions) * 1000) / 1000 : null, paidSessions: funnel.paidSessions, campaignSessions: funnel.campaignSessions, chains },
    inputs,
    funnel,
    window: { start: window.instantFrom, end: window.instantTo },
  };
}

/** Raises one decision per campaign for the first broken stage of its chain (AHM-260). A failed read throws, so the last good findings stay. */
export function createFunnelChainFindingSource(deps: Partial<Deps> = {}): FindingDraftSource {
  const money = deps.money ?? moneyService;
  return async (storeId, now) => {
    const loaded = await loadCampaignChains(storeId, now, deps);
    if (!loaded || !loaded.inputs) return [];
    const { read, inputs, window } = loaded;
    if (read.chains.every((c) => c.firstBroken === null)) return [];
    const economics = await orderEconomics(money, storeId);
    return chainDrafts(read.chains, inputs.inputs, { economics, window: { ...window, days: read.range.days }, now });
  };
}

export const funnelChainFindingSource = createFunnelChainFindingSource();
