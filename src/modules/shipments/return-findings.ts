/**
 * Findings about why and where parcels come back (AHM-311). Pure: one returns read in, drafts out. Courier stores only.
 *
 * Built on the same breakdown the Delivery screen shows, so a finding never names a number the screen does not have. There is no driver
 * finding: the courier's documentation names no driver on a delivery.
 */
import type { RecommendationDraft } from '../intelligence/index.js';
import type { returnsBreakdown } from './return-reasons.js';

/** Returns each period needs before a change in the share of one reason is a signal. */
export const MIN_RETURNS = 20;
export const MIN_WRONG_ADDRESS_SHARE = 15;
/** The share must be this many times the period before. */
export const MIN_SHARE_RISE = 1.5;
/** Closed parcels an area needs, how often it must send parcels back (percent), and how far above the store that is. */
export const MIN_AREA_CLOSED = 20;
export const MIN_AREA_RATE = 15;
export const MIN_TIMES_STORE_RATE = 1.5;
const RULE_VERSION = '1';

export interface ReturnFindingInput {
  window: { from: string; to: string };
  previousWindow: { from: string; to: string };
  returns: ReturnType<typeof returnsBreakdown>;
}

const day = (value: string, end = false) => new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

export function returnFindingDrafts({ window, previousWindow, returns }: ReturnFindingInput): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  const base = {
    ruleVersion: RULE_VERSION,
    category: 'COMMERCE_HEALTH' as const,
    entityType: 'STORE' as const,
    entityId: null,
    externalEntityId: null,
    entityName: null,
    evidenceQuality: 'MEDIUM' as const,
    attributionPrecision: 'SHOPIFY_COMMERCE' as const,
    observationStart: day(window.from),
    observationEnd: day(window.to, true),
    comparisonStart: day(previousWindow.from),
    comparisonEnd: day(previousWindow.to, true),
  };

  const address = returns.why.find((r) => r.reason === 'WRONG_ADDRESS');
  const before = address?.previousSharePercent ?? null;
  if (address?.sharePercent != null && before !== null && returns.returned >= MIN_RETURNS && returns.previousReturned >= MIN_RETURNS && address.sharePercent >= MIN_WRONG_ADDRESS_SHARE && address.sharePercent >= before * MIN_SHARE_RISE) {
    drafts.push({
      ...base,
      ruleId: 'delivery_wrong_address_rising',
      severity: address.sharePercent >= 2 * MIN_WRONG_ADDRESS_SHARE ? 'HIGH' : 'MEDIUM',
      title: 'More parcels come back because of the address',
      summary: `${address.count} of ${returns.returned} returned parcels came back with a wrong or incomplete address (${address.sharePercent}%), up from ${before}% in the period before.`,
      suggestedAction: 'Make the city, district, street and phone fields required at checkout, and confirm unclear addresses before the parcel ships.',
      impactScore: clamp01(address.sharePercent / 50),
      confidenceScore: 0.7,
      urgencyScore: 0.5,
      limitations: [{ code: 'RETURN_REASON_WORDING', message: 'The reason is read from the courier’s own wording, which has not been checked on a live Bosta account yet.' }],
      evidence: { source: 'COURIER_OUTCOMES', returnedParcels: returns.returned, wrongAddressParcels: address.count, wrongAddressSharePercent: address.sharePercent, previousWrongAddressSharePercent: before },
    });
  }

  // Districts are closer to the cause than cities, so a city is only named when no district stands out.
  const standsOut = (group: typeof returns.areas) => {
    const store = group.storeReturnRate;
    if (store === null) return undefined;
    return group.rows.find((r) => r.parcels >= MIN_AREA_CLOSED && r.returnRate !== null && r.returnRate >= MIN_AREA_RATE && r.returnRate >= store * MIN_TIMES_STORE_RATE);
  };
  const area = standsOut(returns.districts) ?? standsOut(returns.areas);
  const storeRate = returns.areas.storeReturnRate;
  if (area && area.returnRate !== null && storeRate !== null) {
    drafts.push({
      ...base,
      ruleId: 'delivery_area_returns_high',
      severity: area.returnRate >= 30 ? 'HIGH' : 'MEDIUM',
      title: `${area.area} sends back ${area.returnRate}% of its parcels`,
      summary: `${area.returned} of ${area.parcels} finished parcels to ${area.area} came back (${area.returnRate}%), against ${storeRate}% across the store.`,
      suggestedAction: `Confirm orders to ${area.area} by phone before they ship, and ask for a deposit or card payment there if the rate stays high.`,
      impactScore: clamp01((area.returnRate - storeRate) / 50),
      confidenceScore: area.parcels >= 50 ? 0.85 : 0.7,
      urgencyScore: area.returnRate >= 30 ? 0.7 : 0.5,
      limitations: [],
      evidence: { source: 'COURIER_OUTCOMES', area: area.area, finishedParcels: area.parcels, returnedParcels: area.returned, areaReturnRatePercent: area.returnRate, storeReturnRatePercent: storeRate },
    });
  }
  return drafts;
}
