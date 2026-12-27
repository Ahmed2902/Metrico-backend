import { addDateDays } from '../../lib/store-dates.js';
import type { FindingDraftSource, RecommendationDraft } from '../intelligence/index.js';
import type { CommerceSnapshot } from './commerce.engine.js';
import { commerceService, type CommerceService } from './commerce.service.js';

/**
 * Two products that many customers buy in one order, while enough buyers of the first leave without the second. Reads the pairs
 * of the commerce analysis (90 days, 100 orders, 10 pair orders, 1.5 times more often than by chance), so the rule for what
 * counts as a pair stays in one place. It never promises extra sales: buying together is seen, not proven to be caused.
 */
export const BUNDLE_RULE_VERSION = '1';
export const BUNDLE_FINDINGS_CONFIG = { max: 3, minWithoutPartner: 5, windowDays: 90 } as const;

const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

export function bundleFindingDrafts(snapshot: Pick<CommerceSnapshot, 'readiness' | 'window' | 'pairs'>): RecommendationDraft[] {
  // With order history still missing, "never bought together" and "often bought together" are both guesses.
  if (!snapshot.readiness.complete) return [];
  const observationEnd = new Date(`${snapshot.window.to}T23:59:59.999Z`);
  const observationStart = new Date(`${addDateDays(snapshot.window.to, -(BUNDLE_FINDINGS_CONFIG.windowDays - 1))}T00:00:00.000Z`);
  return snapshot.pairs
    .map((pair) => {
      // Orders with each product, from the pair's own shares: confidence is pair orders over orders with `a`.
      const withA = Math.round(pair.orders / pair.confidence);
      const withB = Math.round((pair.orders * pair.baskets) / (withA * pair.lift));
      // The product bought in more orders is the page to offer the other one on.
      const main = withA >= withB ? { id: pair.a, title: pair.aTitle, orders: withA } : { id: pair.b, title: pair.bTitle, orders: withB };
      const partner = withA >= withB ? { id: pair.b, title: pair.bTitle } : { id: pair.a, title: pair.aTitle };
      return { pair, main, partner, without: main.orders - pair.orders };
    })
    .filter((p) => p.without >= BUNDLE_FINDINGS_CONFIG.minWithoutPartner)
    .sort((x, y) => y.without - x.without || y.pair.lift - x.pair.lift || x.main.id.localeCompare(y.main.id))
    // One per main product: two offers on one page compete with each other.
    .filter((p, i, all) => all.findIndex((q) => q.main.id === p.main.id) === i)
    .slice(0, BUNDLE_FINDINGS_CONFIG.max)
    .map(({ pair, main, partner, without }) => ({
      ruleId: 'product_bought_together',
      ruleVersion: BUNDLE_RULE_VERSION,
      category: 'COMMERCE_HEALTH' as const,
      severity: 'LOW' as const,
      entityType: 'PRODUCT' as const,
      entityId: main.id,
      externalEntityId: null,
      entityName: main.title,
      title: `Customers buy ${main.title} and ${partner.title} together`,
      summary: `${pair.orders} of the ${main.orders} orders with ${main.title} in the last ${BUNDLE_FINDINGS_CONFIG.windowDays} days also had ${partner.title}, ${round(pair.lift)} times more often than by chance. The other ${without} left without it.`,
      suggestedAction: `Offer ${partner.title} on the page of ${main.title} and in the cart, or sell the two as one set. Compare the average order value of the two weeks after with the two weeks before.`,
      impactScore: Math.min(1, 0.2 + without / 200),
      confidenceScore: 0.7,
      urgencyScore: 0.2,
      evidenceQuality: 'MEDIUM' as const,
      attributionPrecision: 'SHOPIFY_COMMERCE' as const,
      limitations: [
        { code: 'ASSOCIATION_ONLY', message: 'This shows what is bought together. It does not prove that offering it brings more sales.' },
        { code: 'SET_MARGIN_NOT_CHECKED', message: 'Before you discount a set, check that both products still earn after their cost.' },
      ],
      observationStart,
      observationEnd,
      comparisonStart: null,
      comparisonEnd: null,
      evidence: { source: 'SHOPIFY_COMMERCE', pairOrders: pair.orders, ordersWithProduct: main.orders, ordersWithoutPartner: without, timesMoreThanChance: round(pair.lift), partnerProductId: partner.id, ordersRead: pair.baskets },
    }));
}

/** Raises them from the stored 28-day commerce analysis, which the scheduler already keeps up to date. */
export function createBundleFindingSource(commerce: Pick<CommerceService, 'read'> = commerceService): FindingDraftSource {
  return async (storeId) => bundleFindingDrafts(await commerce.read(storeId, 28));
}
export const bundleFindingSource = createBundleFindingSource();
