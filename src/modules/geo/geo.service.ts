import { prisma } from '../../lib/prisma.js';
import { auditCatalogProduct, identifyAiReferral, type AiReferralSource } from './geo-readiness.js';

const PRODUCT_LIMIT = 200;
const SESSION_LIMIT = 3000;
const SOURCES: AiReferralSource[] = ['ChatGPT', 'Perplexity', 'Gemini', 'Copilot', 'Claude', 'Other AI'];

export async function geoOverview(storeId: string, days: number) {
  const to = new Date();
  const from = new Date(to.getTime() - days * 86400_000);
  const [store, products, sessions] = await Promise.all([
    prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { currencyCode: true, myshopifyDomain: true, primaryDomainUrl: true,
        shopifyConnection: { select: { status: true, lastSyncedAt: true } } },
    }),
    prisma.product.findMany({
      where: { storeId, deletedAt: null, status: 'ACTIVE' },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: PRODUCT_LIMIT + 1,
      select: { id: true, title: true, handle: true, vendor: true, productType: true,
        status: true, rawJson: true,
        variants: { where: { deletedAt: null }, take: 20,
          select: { price: true, availableForSale: true } } },
    }),
    prisma.storefrontSession.findMany({
      where: { storeId, startedAt: { gte: from, lte: to } },
      orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
      take: SESSION_LIMIT + 1,
      select: { orderId: true, touches: { orderBy: { ordinal: 'asc' }, take: 25,
        select: { referrerUrl: true, utmSource: true } } },
    }),
  ]);

  const productTruncated = products.length > PRODUCT_LIMIT;
  const assessed = products.slice(0, PRODUCT_LIMIT).map(auditCatalogProduct);
  const needsAttention = assessed.filter((item) => item.issueCount > 0)
    .sort((a, b) => b.issueCount - a.issueCount || a.title.localeCompare(b.title))
    .slice(0, 50);
  const sessionTruncated = sessions.length > SESSION_LIMIT;
  const referred = sessions.slice(0, SESSION_LIMIT).flatMap((session) => {
    const source = session.touches.map(identifyAiReferral).find((item) => item !== null);
    return source ? [{ source, orderId: session.orderId }] : [];
  });

  const orderIds = [...new Set(referred.flatMap((s) => s.orderId ? [s.orderId] : []))];
  const orders = orderIds.length ? await prisma.order.findMany({
    where: { storeId, id: { in: orderIds }, isTest: false, cancelledAt: null, currencyCode: store.currencyCode },
    select: { id: true, currentTotalAmount: true },
  }) : [];
  const orderAmounts = new Map(orders.map((order) => [order.id, Number(order.currentTotalAmount ?? 0)]));
  const creditedOrders = new Set<string>();
  const bySource = SOURCES.map((source) => ({ source, observedSessions: 0, linkedOrders: 0, linkedRevenue: 0 }));
  for (const session of referred) {
    const row = bySource.find((item) => item.source === session.source)!;
    row.observedSessions += 1;
    if (!session.orderId || creditedOrders.has(session.orderId) || !orderAmounts.has(session.orderId)) continue;
    creditedOrders.add(session.orderId);
    row.linkedOrders += 1;
    row.linkedRevenue += orderAmounts.get(session.orderId)!;
  }
  const total = bySource.reduce((acc, row) => ({
    observedSessions: acc.observedSessions + row.observedSessions,
    linkedOrders: acc.linkedOrders + row.linkedOrders,
    linkedRevenue: acc.linkedRevenue + row.linkedRevenue,
  }), { observedSessions: 0, linkedOrders: 0, linkedRevenue: 0 });

  return {
    window: { days, from: from.toISOString(), to: to.toISOString() },
    catalog: {
      scannedProducts: assessed.length, truncated: productTruncated,
      checkedProductLimit: PRODUCT_LIMIT,
      productsWithImprovements: assessed.filter((item) => item.issueCount > 0).length,
      productsWithIncompleteEvidence: assessed.filter((item) => !item.catalogEvidenceAvailable).length,
      products: needsAttention,
      notes: [
        'Checks use synchronized Shopify catalog data, not the live storefront HTML.',
        'Shopify Catalog eligibility, product structured data, crawler accessibility, indexation, and AI recommendations are not verified by this report.',
        'No AI search position, citation count, or recommendation probability is calculated.',
      ],
    },
    referrals: {
      currency: store.currencyCode, total, bySource,
      truncated: sessionTruncated, sessionLimit: SESSION_LIMIT,
      methodology: 'Distinct observed storefront sessions with a recognized AI referrer or explicit AI UTM source, using the first 25 recorded touches per session. Linked orders use Shopify order values in store currency, exclude tests/cancellations, and are counted once, not attributed causally.',
      limitations: [
        'Direct visits, unavailable referrers, app-to-browser transitions, and Google AI Overview traffic without an explicit AI source may not be identifiable.',
        'Order linking and tracking consent affect coverage. This is not a ranking or impression measurement.',
        ...(sessionTruncated ? ['Only the newest ' + SESSION_LIMIT + ' storefront sessions were inspected; totals are partial.'] : []),
      ],
    },
    store: {
      domain: store.primaryDomainUrl ?? 'https://' + store.myshopifyDomain,
      shopifyConnected: store.shopifyConnection?.status === 'ACTIVE',
      lastShopifySync: store.shopifyConnection?.lastSyncedAt ?? null,
    },
  };
}
