import { checkoutProofHash, customerProofHash } from '../../tracking-core/index.js';
import { canonicalPurchaseFacts } from '../../tracking-core/index.js';
import { verifyCartReceipt } from '../../tracking-core/index.js';
import { extractStorefrontAttribution, sanitizeAttributionValue, sanitizeStorefrontUrl } from '../../tracking-core/index.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { normaliseRegion } from '../../regions/index.js';
import { gatewayKeyOf } from '../../../lib/payment-gateway-key.js';
import { prisma } from '../../../lib/prisma.js';
import { currentShippingTax } from './shopify-order.tax-fields.js';
import { orderTrackingNumbers } from './shopify-order.tracking-fields.js';
import type {
  ShopifyOrderLineItem,
  ShopifyRefund,
  ShopifyRefundTransaction,
} from './shopify-order.schema.js';
import type { PersistedShopifyOrder, ShopifyImportedOrder } from './shopify-order.types.js';

function optionalDate(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}

function moneyAmount(value: { shopMoney: { amount: string } } | null | undefined): string | null {
  return value?.shopMoney.amount ?? null;
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

/** Parcels older than this are not worth reading orders for. */
const TRACKING_MAX_DAYS = 370;

export class ShopifyOrderRepository {
  /** A full order history was read: the VAT rule of the store can be decided. A minute later, once the run is marked as finished. */
  async announceHistoryRead() {
    await prisma.$executeRaw`SELECT metrico_schedule_work('vatSwitch', CURRENT_TIMESTAMP + INTERVAL '1 minute')`;
  }

  findPendingJourneyOrders(storeId: string) {
    return prisma.order.findMany({ where: { storeId, sourceName: 'web', isTest: false, cancelledAt: null,
      OR: [{ customerJourneyReady: false }, { purchaseFacts: { equals: Prisma.DbNull } }],
      shopifyCreatedAt: { gte: new Date(Date.now() - 3 * 86400_000) },
      updatedAt: { lte: new Date(Date.now() - 15 * 60_000) } },
      select: { shopifyOrderId: true }, orderBy: { updatedAt: 'asc' }, take: 50 });
  }
  async upsertOrderWithLineItems(
    storeId: string,
    order: ShopifyImportedOrder,
  ): Promise<PersistedShopifyOrder | null> {
    return prisma.$transaction(async (tx) => {
      const redaction = await tx.shopifyOrderRedaction.findUnique({
        where: {
          storeId_shopifyOrderId: {
            storeId,
            shopifyOrderId: order.id,
          },
        },
        select: { id: true },
      });
      if (redaction) return null;
      const receipt = verifyCartReceipt(order.customAttributes?.find(a => a.key === '_metrico_touch')?.value,
        storeId, order.cartToken);
      const connection = receipt ? await tx.shopifyConnection.findUnique({ where: { storeId }, select: { status: true, installedAt: true } }) : null;
      const recoveryEventId = receipt && connection?.status === 'ACTIVE' && connection.installedAt.toISOString() === receipt.generation
        ? receipt.eventId : undefined;

      const savedOrder = await tx.order.upsert({
        where: {
          storeId_shopifyOrderId: {
            storeId,
            shopifyOrderId: order.id,
          },
        },
        create: {
          storeId,
          ...this.orderData(storeId, order),
          ...(recoveryEventId ? { recoveryEventId } : {}),
          ...(canonicalPurchaseFacts(order) ? { purchaseFacts: asJson(canonicalPurchaseFacts(order)) } : {}),
        },
        update: { ...this.orderData(storeId, order), ...(recoveryEventId ? { recoveryEventId } : {}) },
        select: { id: true },
      });

      // Region only, and only when the sync asked for it: an order synced without the field leaves any earlier region alone.
      if (order.shippingAddress !== undefined) await this.saveRegion(tx, storeId, savedOrder.id, order.shippingAddress);

      // Only when Shopify sent the list: an order synced without the field leaves any earlier gateways alone.
      if (order.paymentGatewayNames) await this.saveGateways(tx, storeId, savedOrder.id, order.paymentGatewayNames);

      // The same rule: without the field, numbers read earlier stay.
      if (order.fulfillments) {
        const numbers = orderTrackingNumbers(order.fulfillments);
        await tx.orderTracking.upsert({ where: { orderId: savedOrder.id }, create: { storeId, orderId: savedOrder.id, numbers }, update: { numbers, readAt: new Date() } });
      }

      // Upgrade existing orders once. A later reconcile never changes frozen facts.
      const facts = canonicalPurchaseFacts(order);
      if (facts) await tx.order.updateMany({
        where: { id: savedOrder.id, storeId, purchaseFacts: { equals: Prisma.DbNull } },
        data: { purchaseFacts: asJson(facts) },
      });

      const productIds = this.uniqueIds(order.lineItems, (line) => line.product?.id);
      const variantIds = this.uniqueIds(order.lineItems, (line) => line.variant?.id);
      const lineItemIds = order.lineItems.map((lineItem) => lineItem.id);
      const [products, variants, existingLineItems] = await Promise.all([
        productIds.length
          ? tx.product.findMany({
              where: { storeId, shopifyProductId: { in: productIds } },
              select: { id: true, shopifyProductId: true },
            })
          : [],
        variantIds.length
          ? tx.productVariant.findMany({
              where: { storeId, shopifyVariantId: { in: variantIds } },
              select: { id: true, shopifyVariantId: true },
            })
          : [],
        lineItemIds.length
          ? tx.orderLineItem.findMany({
              where: { orderId: savedOrder.id, shopifyLineItemId: { in: lineItemIds } },
              select: { id: true, shopifyLineItemId: true },
            })
          : [],
      ]);

      const productMap = new Map(products.map((product) => [product.shopifyProductId, product.id]));
      const variantMap = new Map(variants.map((variant) => [variant.shopifyVariantId, variant.id]));
      const existingMap = new Map(
        existingLineItems.map((lineItem) => [lineItem.shopifyLineItemId, lineItem.id]),
      );
      const rows = order.lineItems.map((lineItem) => {
        const shopifyProductId = lineItem.product?.id ?? null;
        const shopifyVariantId = lineItem.variant?.id ?? null;
        return {
          lineItem,
          data: this.lineItemData(
            lineItem,
            shopifyProductId ? (productMap.get(shopifyProductId) ?? null) : null,
            shopifyVariantId ? (variantMap.get(shopifyVariantId) ?? null) : null,
          ),
        };
      });

      const newRows = rows.filter((row) => !existingMap.has(row.lineItem.id));
      if (newRows.length > 0) {
        await tx.orderLineItem.createMany({
          data: newRows.map((row) => ({
            orderId: savedOrder.id,
            shopifyLineItemId: row.lineItem.id,
            ...row.data,
          })),
          skipDuplicates: true,
        });
      }

      for (const row of rows) {
        const id = existingMap.get(row.lineItem.id);
        if (!id) continue;
        await tx.orderLineItem.update({
          where: { id },
          data: row.data,
          select: { id: true },
        });
      }

      const persistedLineItems = lineItemIds.length
        ? await tx.orderLineItem.findMany({
            where: { orderId: savedOrder.id, shopifyLineItemId: { in: lineItemIds } },
            select: { id: true, shopifyLineItemId: true },
          })
        : [];

      return { id: savedOrder.id, lineItems: persistedLineItems };
    });
  }

  /**
   * Which orders are read for their tracking numbers, or null when no parcel waits for an order. First the orders of the time the waiting
   * parcels cover that were never read, newest first, over several syncs when there are many; then the last month again, for a number
   * added without a webhook.
   */
  async trackingWindow(storeId: string, now = new Date()): Promise<{ from: Date; to: Date | null } | null> {
    const ago = (days: number) => new Date(now.getTime() - days * 86400_000);
    const waiting = { storeId, linkedOrderId: null, successorShipmentId: null, trackingNumber: { not: null }, kind: { in: ['FORWARD' as const, 'EXCHANGE' as const, 'UNKNOWN' as const] } };
    const oldest = await prisma.courierShipment.findFirst({
      where: { ...waiting, OR: [{ providerCreatedAt: { gte: ago(TRACKING_MAX_DAYS) } }, { providerCreatedAt: null, createdAt: { gte: ago(TRACKING_MAX_DAYS) } }] },
      orderBy: { createdAt: 'asc' }, select: { id: true },
    });
    if (!oldest) return null;
    const { _min } = await prisma.courierShipment.aggregate({ where: { ...waiting, providerCreatedAt: { gte: ago(TRACKING_MAX_DAYS) } }, _min: { providerCreatedAt: true } });
    // An order is placed before its parcel is made, sometimes weeks before.
    const from = new Date(Math.max(ago(TRACKING_MAX_DAYS).getTime(), (_min.providerCreatedAt ?? ago(30)).getTime() - 30 * 86400_000));
    const { _min: first, _max: last } = await prisma.order.aggregate({ where: { storeId, shopifyCreatedAt: { gte: from }, tracking: null }, _min: { shopifyCreatedAt: true }, _max: { shopifyCreatedAt: true } });
    if (!first.shopifyCreatedAt || !last.shopifyCreatedAt) return { from: new Date(Math.max(from.getTime(), ago(30).getTime())), to: null };
    return { from: first.shopifyCreatedAt, to: last.shopifyCreatedAt };
  }

  /** Saves the numbers of orders Metrico has. Returns the orders whose numbers are new, so their parcels can be matched. */
  async saveTracking(storeId: string, read: Array<{ shopifyOrderId: string; numbers: string[] }>) {
    const orders = await prisma.order.findMany({
      where: { storeId, shopifyOrderId: { in: read.map((r) => r.shopifyOrderId) } },
      select: { id: true, name: true, shopifyOrderId: true, tracking: { select: { numbers: true } } },
    });
    const numbersOf = new Map(read.map((r) => [r.shopifyOrderId, r.numbers]));
    const changed: Array<{ name: string; shopifyOrderId: string; trackingNumbers: string[] }> = [];
    for (const order of orders) {
      const numbers = numbersOf.get(order.shopifyOrderId) ?? [];
      if (order.tracking && order.tracking.numbers.join() === numbers.join()) continue;
      await prisma.orderTracking.upsert({ where: { orderId: order.id }, create: { storeId, orderId: order.id, numbers }, update: { numbers, readAt: new Date() } });
      if (numbers.length > 0) changed.push({ name: order.name, shopifyOrderId: order.shopifyOrderId, trackingNumbers: numbers });
    }
    return changed;
  }

  /** After a read of this time: an order Shopify did not return is not asked for again on every sync. */
  async markTrackingRead(storeId: string, from: Date, to: Date | null): Promise<void> {
    const unread = await prisma.order.findMany({ where: { storeId, shopifyCreatedAt: { gte: from, ...(to ? { lte: to } : {}) }, tracking: null }, select: { id: true }, take: 10_000 });
    if (unread.length > 0) await prisma.orderTracking.createMany({ data: unread.map(({ id }) => ({ storeId, orderId: id })), skipDuplicates: true });
  }

  /** The shipping tax of an order with refunds, once all of them are read. */
  async saveShippingTax(storeId: string, orderId: string, tax: string): Promise<void> {
    await prisma.order.updateMany({ where: { id: orderId, storeId }, data: { currentShippingTaxAmount: tax } });
  }

  /** The shipping a refund gave back, when it is not what we have. The row is left alone otherwise, so its age still says when it changed. */
  async saveRefundedShipping(storeId: string, shopifyRefundId: string, shipping: { subtotal: string; tax: string }): Promise<void> {
    await prisma.refund.updateMany({
      where: { shopifyRefundId, order: { storeId }, OR: [{ shippingSubtotal: null }, { shippingTax: null }, { NOT: { shippingSubtotal: shipping.subtotal, shippingTax: shipping.tax } }] },
      data: { shippingSubtotal: shipping.subtotal, shippingTax: shipping.tax },
    });
  }

  /** Refunds with money and no product line whose shipping part was never read. A few a day: a store has only a handful. */
  findRefundsWithoutShippingRead(storeId: string) {
    return prisma.refund.findMany({
      where: { order: { storeId }, shippingSubtotal: null, lineItems: { none: {} }, OR: [{ totalRefunded: null }, { totalRefunded: { not: 0 } }] },
      select: { shopifyRefundId: true }, orderBy: { shopifyCreatedAt: 'desc' }, take: 50,
    });
  }

  async upsertRefundWithLineItems(
    storeId: string,
    order: PersistedShopifyOrder,
    refund: ShopifyRefund,
  ): Promise<boolean> {
    const lineItemMap = new Map(
      order.lineItems.map((lineItem) => [lineItem.shopifyLineItemId, lineItem.id]),
    );
    if (
      refund.refundLineItems.nodes.some((lineItem) => !lineItemMap.has(lineItem.lineItem.id))
    ) {
      return false;
    }

    return prisma.$transaction(async (tx) => {
      // Refund line replacement would otherwise invalidate reports on every unchanged sync.
      // Compare inside PostgreSQL and return only the equality marker, never the raw payload.
      const [existing] = await tx.$queryRaw<{ unchanged: boolean }[]>`
        SELECT "rawJson" = ${JSON.stringify(refund)}::jsonb AS unchanged
        FROM "Refund" WHERE "orderId" = ${order.id}::uuid AND "shopifyRefundId" = ${refund.id}
        FOR UPDATE
      `;
      if (existing?.unchanged) return true;

      const locationIds = [
        ...new Set(
          refund.refundLineItems.nodes
            .map((lineItem) => lineItem.location?.id)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const locations = locationIds.length
        ? await tx.location.findMany({
            where: { storeId, shopifyLocationId: { in: locationIds } },
            select: { id: true, shopifyLocationId: true },
          })
        : [];
      const locationMap = new Map(
        locations.map((location) => [location.shopifyLocationId, location.id]),
      );

      const savedRefund = await tx.refund.upsert({
        where: {
          orderId_shopifyRefundId: {
            orderId: order.id,
            shopifyRefundId: refund.id,
          },
        },
        create: {
          orderId: order.id,
          ...this.refundData(refund),
        },
        update: this.refundData(refund),
        select: { id: true },
      });

      for (const transaction of refund.transactions ?? []) {
        await tx.refundTransaction.upsert({
          where: {
            refundId_shopifyTransactionId: {
              refundId: savedRefund.id,
              shopifyTransactionId: transaction.id,
            },
          },
          create: { refundId: savedRefund.id, ...this.transactionData(transaction) },
          update: this.transactionData(transaction),
        });
      }

      await tx.refundLineItem.deleteMany({ where: { refundId: savedRefund.id } });
      if (refund.refundLineItems.nodes.length > 0) {
        await tx.refundLineItem.createMany({
          data: refund.refundLineItems.nodes.map((lineItem) => ({
            refundId: savedRefund.id,
            orderLineItemId: lineItemMap.get(lineItem.lineItem.id)!,
            locationId: lineItem.location?.id
              ? (locationMap.get(lineItem.location.id) ?? null)
              : null,
            shopifyRefundLineId: lineItem.id ?? null,
            quantity: lineItem.quantity,
            restocked: lineItem.restocked,
            restockType: lineItem.restockType,
            price: moneyAmount(lineItem.priceSet),
            subtotal: moneyAmount(lineItem.subtotalSet),
            tax: moneyAmount(lineItem.totalTaxSet),
            rawJson: asJson(lineItem),
          })),
        });
      }

      return true;
    });
  }

  /** The gateways Shopify names on the order. With several, the amount each took is not known and is never split by guess. */
  private async saveGateways(tx: Prisma.TransactionClient, storeId: string, orderId: string, names: string[]) {
    const byKey = new Map(names.map((name) => [gatewayKeyOf(name), name.trim()]).filter((entry): entry is [string, string] => entry[0] !== ''));
    await tx.orderPaymentGateway.deleteMany({ where: { storeId, orderId, gatewayKey: { notIn: [...byKey.keys()] } } });
    if (byKey.size > 0) {
      await tx.orderPaymentGateway.createMany({
        data: [...byKey].map(([gatewayKey, gatewayName]) => ({ storeId, orderId, gatewayKey, gatewayName })),
        skipDuplicates: true,
      });
    }
  }

  private async saveRegion(
    tx: Prisma.TransactionClient,
    storeId: string,
    orderId: string,
    address: NonNullable<ShopifyImportedOrder['shippingAddress']> | null,
  ) {
    const raw = address ?? {};
    const region = normaliseRegion(raw);
    const data = {
      status: region.status,
      method: region.method,
      countryCode: region.countryCode,
      regionKey: region.regionKey,
      rawProvince: raw.province ?? null,
      rawProvinceCode: raw.provinceCode ?? null,
      rawCity: raw.city ?? null,
    };
    await tx.orderRegion.upsert({ where: { orderId }, create: { storeId, orderId, ...data }, update: data });
  }

  private orderData(storeId: string, order: ShopifyImportedOrder) {
    const journey = order.customerJourneySummary;
    const evidenceExpiry = new Date(new Date(order.processedAt ?? order.createdAt).getTime() + 30 * 86400_000);
    const retainEvidence = evidenceExpiry > new Date();
    return {
      shopifyOrderId: order.id,
      ...(order.checkoutToken !== undefined ? { checkoutTokenHash: checkoutProofHash(storeId, order.checkoutToken) } : {}),
      name: order.name,
      shopifyCreatedAt: new Date(order.createdAt),
      processedAt: optionalDate(order.processedAt),
      shopifyUpdatedAt: optionalDate(order.updatedAt),
      cancelledAt: optionalDate(order.cancelledAt),
      cancelReason: order.cancelReason ?? null,
      sourceName: order.sourceName ?? null,
      isB2B: order.purchasingEntity?.__typename === 'PurchasingCompany',
      isTest: order.test,
      currencyCode: order.currencyCode,
      presentmentCurrencyCode: order.presentmentCurrencyCode ?? null,
      displayFinancialStatus: order.displayFinancialStatus ?? null,
      displayFulfillmentStatus: order.displayFulfillmentStatus ?? null,
      currentSubtotalLineItemsQuantity: order.currentSubtotalLineItemsQuantity ?? null,
      currentSubtotalAmount: moneyAmount(order.currentSubtotalPriceSet),
      currentShippingAmount: moneyAmount(order.currentShippingPriceSet),
      currentTotalDiscountsAmount: moneyAmount(order.currentTotalDiscountsSet),
      currentTotalTaxAmount: moneyAmount(order.currentTotalTaxSet),
      currentTotalAmount: moneyAmount(order.currentTotalPriceSet),
      // Whether prices hold the tax never changes for an order, so a read without the field leaves it alone. An amount of tax
      // belongs to the prices of the same read: beside newer prices it would be wrong, so without it the tax is not read.
      ...(typeof order.taxesIncluded === 'boolean' ? { taxesIncluded: order.taxesIncluded } : {}),
      currentShippingTaxAmount: !order.shippingLines || order.refunds.length > 0 ? null : currentShippingTax({
        currencyCode: order.currencyCode, taxesIncluded: order.taxesIncluded, shipping: order.currentShippingPriceSet.shopMoney, lines: order.shippingLines, refunds: [],
      }),
      discountCodes: order.discountCodes,
      // Only when the sync asked for it: an order synced without the field leaves any earlier key alone. A guest order has null.
      ...(order.customer !== undefined ? { customerKey: order.customer ? customerProofHash(storeId, order.customer.id) : null } : {}),
      customerOrderIndex: journey?.customerOrderIndex ?? null,
      daysToConversion: journey?.daysToConversion ?? null,
      customerJourneyReady: journey?.ready ?? null,
      matchEvidenceExpiresAt: evidenceExpiry,
      ...(!retainEvidence ? { journeyTouches: Prisma.DbNull, recoveryEventId: null } : journey?.ready ? { journeyTouches: asJson([journey.firstVisit, journey.lastVisit].flatMap(v => {
        if (!v) return [];
        const u = v.utmParameters;
        const landing = extractStorefrontAttribution(v.landingPage);
        return [{ eventAt: v.occurredAt, ...landing,
          utmSource: sanitizeAttributionValue(u?.source) ?? landing.utmSource, utmMedium: sanitizeAttributionValue(u?.medium) ?? landing.utmMedium,
          utmCampaign: sanitizeAttributionValue(u?.campaign) ?? landing.utmCampaign, utmContent: sanitizeAttributionValue(u?.content) ?? landing.utmContent,
          landingPageUrl: sanitizeStorefrontUrl(v.landingPage), referrerUrl: sanitizeStorefrontUrl(v.referrerUrl) }];
      })) } : {}),
      rawJson: asJson(Object.fromEntries(Object.entries(order).filter(([key]) => !['checkoutToken', 'cartToken', 'customAttributes', 'customerJourneySummary', 'shippingAddress', 'customer', 'fulfillments'].includes(key)))),
    };
  }

  private lineItemData(
    lineItem: ShopifyOrderLineItem,
    productId: string | null,
    variantId: string | null,
  ) {
    return {
      productId,
      variantId,
      shopifyProductId: lineItem.product?.id ?? null,
      shopifyVariantId: lineItem.variant?.id ?? null,
      sku: lineItem.sku ?? null,
      title: lineItem.title,
      variantTitle: lineItem.variantTitle ?? null,
      quantity: lineItem.quantity,
      currentQuantity: lineItem.currentQuantity,
      refundableQuantity: lineItem.refundableQuantity ?? null,
      originalUnitPrice: moneyAmount(lineItem.originalUnitPriceSet),
      originalTotal: moneyAmount(lineItem.originalTotalSet),
      discountedTotal: moneyAmount(lineItem.discountedTotalSet),
      discountedUnitPriceAfterAllDiscounts: moneyAmount(
        lineItem.discountedUnitPriceAfterAllDiscountsSet,
      ),
      totalDiscount: moneyAmount(lineItem.totalDiscountSet),
      discountAllocations: lineItem.discountAllocations ? asJson(lineItem.discountAllocations) : Prisma.DbNull,
      // Always of the same read as the price and the quantity.
      taxLines: lineItem.taxLines ? asJson(lineItem.taxLines) : Prisma.DbNull,
      priceAfterDiscountsBeforeTax: lineItem.priceAfterAllDiscountsBeforeTaxesSet ? moneyAmount(lineItem.priceAfterAllDiscountsBeforeTaxesSet) : null,
      requiresShipping: lineItem.requiresShipping,
      restockable: lineItem.restockable,
      rawJson: asJson(lineItem),
    };
  }

  /** Status stays exactly as Shopify reports it; shop and presentment amounts stay separate. */
  private transactionData(transaction: ShopifyRefundTransaction) {
    return {
      shopifyTransactionId: transaction.id,
      parentShopifyTransactionId: transaction.parentTransaction?.id ?? null,
      kind: transaction.kind,
      status: transaction.status,
      gateway: transaction.gateway ?? null,
      amount: moneyAmount(transaction.amountSet),
      currencyCode: transaction.amountSet.shopMoney.currencyCode,
      presentmentAmount: transaction.amountSet.presentmentMoney.amount,
      presentmentCurrencyCode: transaction.amountSet.presentmentMoney.currencyCode,
      shopifyCreatedAt: optionalDate(transaction.createdAt),
      processedAt: optionalDate(transaction.processedAt),
      rawJson: asJson(transaction),
    };
  }

  private refundData(refund: ShopifyRefund) {
    return {
      shopifyRefundId: refund.id,
      shopifyCreatedAt: optionalDate(refund.createdAt),
      processedAt: optionalDate(refund.processedAt),
      shopifyUpdatedAt: optionalDate(refund.updatedAt),
      totalRefunded: moneyAmount(refund.totalRefundedSet),
      currencyCode: refund.totalRefundedSet.shopMoney.currencyCode,
      rawJson: asJson(refund),
    };
  }

  private uniqueIds<T>(items: T[], select: (item: T) => string | null | undefined): string[] {
    return [...new Set(items.map(select).filter((id): id is string => Boolean(id)))];
  }
}

