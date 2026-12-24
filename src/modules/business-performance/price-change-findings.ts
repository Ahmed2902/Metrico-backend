/**
 * A price change after which profit is lower. Pure: evaluated price changes go in, rule drafts come out.
 *
 * It only speaks up while the variant still sells at the new price, and it reports what happened since the change. It never
 * says the price was the reason: anything else that moved in the same days is named and lowers the conservative amount.
 */
import { changeOf, moneyRange, type RecommendationDraft, type RecommendationLimitation } from '../intelligence/index.js';
import type { PriceChangeResult } from './price-changes.js';

export const PRICE_CHANGE_RULE_VERSION = '1';
/** Price changes older than this many days are not raised any more. */
export const PRICE_CHANGE_FINDINGS_DAYS = 60;
/** Newest changes that are evaluated in one run. */
export const PRICE_CHANGE_FINDINGS_READ = 500;
export const MAX_PRICE_CHANGE_FINDINGS = 5;

export interface PriceChangeFindingItem extends PriceChangeResult {
  variantId: string;
  productTitle: string;
  variantTitle: string | null;
  currentPrice: number | null;
}

const money = (value: number, currency: string) => `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${currency}`;

export function priceChangeFindingDrafts(input: { currency: string; items: readonly PriceChangeFindingItem[] }): RecommendationDraft[] {
  const { currency } = input;
  // One variant can have several changes in the period. Only its latest one is about the price it sells at now.
  const latest = new Map<string, PriceChangeFindingItem>();
  for (const item of input.items) {
    const known = latest.get(item.variantId);
    if (!known || item.changedOn > known.changedOn) latest.set(item.variantId, item);
  }
  return [...latest.values()]
    .flatMap((item) => (item.verdict === 'WORSE' && item.currentPrice === item.newPrice && item.change.profitPerDay !== null ? [{ item, loss: -item.change.profitPerDay }] : []))
    .sort((a, b) => b.loss - a.loss || a.item.variantId.localeCompare(b.item.variantId))
    .slice(0, MAX_PRICE_CHANGE_FINDINGS)
    .map(({ item, loss }): RecommendationDraft => {
      const name = item.variantTitle ? `${item.productTitle} · ${item.variantTitle}` : item.productTitle;
      const weekly = Math.round(loss * 7);
      const mixed = item.alsoChanged.length > 0;
      const before = item.before.profitPerDay ?? 0;
      const limitations: RecommendationLimitation[] = [
        { code: 'PRICE_IS_NOT_PROVEN_CAUSE', message: 'This compares the days before and after the change. It does not prove the price made the difference.' },
        ...(mixed ? [{ code: 'OTHER_THINGS_CHANGED', message: `Other things moved in the same days: ${item.alsoChanged.map((a) => a.text).join(' ')}` }] : []),
      ];
      const summary = `${name} went from ${money(item.oldPrice, currency)} to ${money(item.newPrice, currency)} on ${item.changedOn}. Since then it makes ${money(loss, currency)} less profit a day: ${money(before, currency)} before, ${money(item.after.profitPerDay ?? 0, currency)} after, over ${item.windowDays} days on each side.`;
      return {
        ruleId: 'price_change_worse',
        ruleVersion: PRICE_CHANGE_RULE_VERSION,
        category: 'COMMERCE_HEALTH',
        severity: loss >= Math.abs(before) * 0.3 ? 'HIGH' : 'MEDIUM',
        entityType: 'VARIANT',
        entityId: item.variantId,
        externalEntityId: null,
        entityName: name,
        attributionPrecision: 'SHOPIFY_COMMERCE',
        title: `${name} makes less profit since its price changed`,
        summary,
        suggestedAction: `Consider setting ${name} back from ${money(item.newPrice, currency)} to ${money(item.oldPrice, currency)}. It makes ${money(loss, currency)} less profit a day since the change.`,
        impactScore: Math.min(1, 0.3 + (before > 0 ? loss / before : 1) * 0.5),
        confidenceScore: mixed ? 0.55 : 0.75,
        urgencyScore: 0.6,
        evidenceQuality: mixed ? 'MEDIUM' : 'HIGH',
        limitations,
        observationStart: new Date(`${item.after.from}T00:00:00.000Z`),
        observationEnd: new Date(`${item.after.to}T23:59:59.999Z`),
        comparisonStart: new Date(`${item.before.from}T00:00:00.000Z`),
        comparisonEnd: new Date(`${item.before.to}T23:59:59.999Z`),
        evidence: {
          source: 'SHOPIFY_ORDERS',
          currency,
          previousPrice: item.oldPrice,
          currentPrice: item.newPrice,
          previousProfitPerDay: item.before.profitPerDay,
          profitPerDay: item.after.profitPerDay,
          previousUnits: item.before.units,
          units: item.after.units,
        },
        decision: {
          action: 'HOLD',
          target: { type: 'VARIANT', id: item.variantId, name },
          change: changeOf({ metric: 'Price', from: item.newPrice, to: item.oldPrice, unit: 'CURRENCY', currency }),
          moneyAtStake: moneyRange({
            low: mixed ? Math.round(weekly / 2) : weekly, expected: weekly, high: weekly, currency, horizonDays: 7, partial: mixed,
            basis: `Profit a day after the change (${money(item.after.profitPerDay ?? 0, currency)}) against before it (${money(before, currency)}), for a week.${mixed ? ' The low end is half, as other things moved in the same days.' : ''}`,
          }),
          because: [{ domain: 'MARGIN', summary, evidenceKeys: ['previousPrice', 'currentPrice', 'previousProfitPerDay', 'profitPerDay'] }],
          reviewAfterDays: 14,
        },
      };
    });
}
