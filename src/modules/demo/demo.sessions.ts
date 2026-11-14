import { setImmediate } from "node:timers/promises";
import type {
  Prisma,
  PrismaClient,
  StorefrontEventName,
} from "../../generated/prisma/client.js";

export type DemoSessionPurchase = {
  key: string;
  recent: boolean;
  orderId: string;
  shopifyOrderId: string;
  processedAt: Date;
  product: {
    productId: string;
    variantId: string;
    shopifyProductId: string;
    shopifyVariantId: string;
    handle: string | null;
  };
};

/** Materialize the same 35 visits per purchase represented by the demo funnel.
 * These rows live only in the isolated demo database, never in the collector or merchant DB.
 */
export async function seedDemoSessions(
  client: PrismaClient,
  store: { id: string; myshopifyDomain: string },
  purchases: DemoSessionPurchase[],
  now: Date,
  id: (key: string) => string,
) {
  const sessions: Prisma.StorefrontSessionCreateManyInput[] = [];
  const touches: Prisma.StorefrontSessionTouchCreateManyInput[] = [];
  const products: Prisma.StorefrontSessionProductCreateManyInput[] = [];
  const events: Prisma.StorefrontEventCreateManyInput[] = [];
  const retentionExpiresAt = new Date(now.getTime() + 90 * 86_400_000);
  const origin = `https://${store.myshopifyDomain}`;

  for (const purchase of purchases) {
    for (let index = 0; index < 35; index++) {
      const key = `${purchase.key}:${index}`;
      const sessionId = id(`session:${key}`);
      const browserSessionId = `demo-${sessionId}`;
      // Repeat pseudonymous visitors so the Pro visitor journey is explorable too.
      const anonymousVisitorId = `demo-${id(`visitor:${index}`)}`;
      const endedAt = new Date(purchase.processedAt.getTime() - index * 30_000);
      const startedAt = new Date(endedAt.getTime() - 180_000 - index * 1_000);
      const pageUrl = purchase.product.handle
        ? `${origin}/products/${encodeURIComponent(purchase.product.handle)}`
        : origin;
      const source = index < 25 ? "TIKTOK" : index < 30 ? "DIRECT" : "REFERRER";
      const referrerUrl =
        source === "REFERRER" ? "https://example.com/demo-guide" : null;
      const utmSource = source === "TIKTOK" ? "tiktok" : null;
      const utmMedium = source === "TIKTOK" ? "paid_social" : null;
      const pageViewCount = index < 20 ? 2 : 1;
      const productViewCount = index < 13 ? 2 : index < 27 ? 1 : 0;
      const addToCartCount = index === 0 ? 2 : index < 5 ? 1 : 0;
      const cartViewCount = index === 0 ? 2 : index < 4 ? 1 : 0;
      const checkout = index < (purchase.recent ? 4 : 2);
      const completed = index === 0;
      const names: StorefrontEventName[] = [
        ...Array<StorefrontEventName>(pageViewCount).fill("PAGE_VIEW"),
        ...Array<StorefrontEventName>(productViewCount).fill("PRODUCT_VIEW"),
        ...Array<StorefrontEventName>(addToCartCount).fill("ADD_TO_CART"),
        ...Array<StorefrontEventName>(cartViewCount).fill("CART_VIEW"),
        ...(checkout ? ["BEGIN_CHECKOUT" as const] : []),
        ...(completed ? ["CHECKOUT_COMPLETED" as const] : []),
      ];
      const eventAt = (ordinal: number) =>
        new Date(
          startedAt.getTime() +
            Math.round(
              ((endedAt.getTime() - startedAt.getTime()) * ordinal) /
                Math.max(1, names.length - 1),
            ),
        );
      const checkoutStartedAt = checkout
        ? eventAt(names.indexOf("BEGIN_CHECKOUT"))
        : null;
      sessions.push({
        id: sessionId,
        storeId: store.id,
        browserSessionId,
        anonymousVisitorId,
        startedAt,
        endedAt,
        lastSourceReceivedAt: endedAt,
        eventCount: names.length,
        pageViewCount,
        productViewCount,
        addToCartCount,
        cartViewCount,
        checkoutStartedAt,
        checkoutCompletedAt: completed ? endedAt : null,
        shopifyOrderExternalId: completed ? purchase.shopifyOrderId : null,
        orderId: completed ? purchase.orderId : null,
        orderLinkStatus: completed ? "LINKED" : "NONE",
        landingPageUrl: pageUrl,
        initialReferrerUrl: referrerUrl,
        retentionExpiresAt,
        materializedAt: now,
        rollupDirtyAt: now,
        behaviorRolledUpAt: now,
        behaviorRolledStartedAt: startedAt,
        attributionRolledUpAt: now,
        attributionRolledStartedAt: startedAt,
      });
      touches.push({
        sessionId,
        ordinal: 0,
        eventAt: startedAt,
        source,
        landingPageUrl: pageUrl,
        referrerUrl,
        utmSource,
        utmMedium,
      });
      if (productViewCount)
        products.push({
          sessionId,
          identityKey: purchase.product.shopifyVariantId,
          shopifyProductExternalId: purchase.product.shopifyProductId,
          shopifyVariantExternalId: purchase.product.shopifyVariantId,
          productId: purchase.product.productId,
          variantId: purchase.product.variantId,
          resolutionStatus: "EXACT",
          viewCount: productViewCount,
          addToCartCount,
          firstSeenAt: startedAt,
          lastSeenAt: endedAt,
        });
      for (const [ordinal, eventName] of names.entries())
        events.push({
          storeId: store.id,
          eventId: `demo-${id(`event:${key}:${ordinal}`)}`,
          sessionId: browserSessionId,
          anonymousVisitorId,
          eventName,
          eventAt: eventAt(ordinal),
          receivedAt: endedAt,
          consentState: "GRANTED",
          adSharingAllowed: false,
          pageUrl,
          landingPageUrl: pageUrl,
          referrerUrl,
          utmSource,
          utmMedium,
          productExternalId:
            eventName === "PRODUCT_VIEW" || eventName === "ADD_TO_CART"
              ? purchase.product.shopifyProductId
              : null,
          variantExternalId:
            eventName === "PRODUCT_VIEW" || eventName === "ADD_TO_CART"
              ? purchase.product.shopifyVariantId
              : null,
          quantity: eventName === "ADD_TO_CART" ? 1 : null,
          shopifyOrderExternalId:
            eventName === "CHECKOUT_COMPLETED" ? purchase.shopifyOrderId : null,
          retentionExpiresAt,
        });
    }
  }
  async function batches<T>(rows: T[], write: (data: T[]) => Promise<unknown>) {
    for (let offset = 0; offset < rows.length; offset += 100) {
      await write(rows.slice(offset, offset + 100));
      await setImmediate();
    }
  }
  await batches(sessions, (data) =>
    client.storefrontSession.createMany({ data }),
  );
  await batches(touches, (data) =>
    client.storefrontSessionTouch.createMany({ data }),
  );
  await batches(products, (data) =>
    client.storefrontSessionProduct.createMany({ data }),
  );
  await batches(events, (data) => client.storefrontEvent.createMany({ data }));
}
