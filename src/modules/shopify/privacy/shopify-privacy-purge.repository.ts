import { prisma } from '../../../lib/prisma.js';
import { PRIVACY_TRANSACTION_OPTIONS } from './shopify-privacy.repository-utils.js';

export class ShopifyPrivacyPurgeRepository {
  async purgeStore(storeId: string, currentDeliveryId: string): Promise<boolean> {
    return prisma.$transaction(
      async (tx) => {
        const store = await tx.store.findUnique({
          where: { id: storeId },
          select: {
            id: true,
            shopifyConnection: { select: { id: true } },
            adConnections: { select: { id: true } },
          },
        });
        if (!store) return false;

        const shopifyConnectionId = store.shopifyConnection?.id ?? null;
        const adConnectionIds = store.adConnections.map((connection) => connection.id);

        const syncRuns = await tx.syncRun.findMany({
          where: {
            OR: [
              ...(shopifyConnectionId ? [{ shopifyConnectionId }] : []),
              ...(adConnectionIds.length > 0 ? [{ adConnectionId: { in: adConnectionIds } }] : []),
            ],
          },
          select: { id: true },
        });
        const syncRunIds = syncRuns.map((run) => run.id);

        const deliveries = await tx.webhookDelivery.findMany({
          where: {
            id: { not: currentDeliveryId },
            OR: [
              ...(shopifyConnectionId ? [{ shopifyConnectionId }] : []),
              ...(adConnectionIds.length > 0 ? [{ adConnectionId: { in: adConnectionIds } }] : []),
            ],
          },
          select: { id: true },
        });
        const deliveryIds = deliveries.map((delivery) => delivery.id);

        // Courier data (Bosta) is store data too. Its history tables reject deletes except under this flag,
        // and shipments point at orders, so all of it goes before the orders do.
        await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
        const courierConnections = await tx.courierConnection.findMany({
          where: { storeId },
          select: { id: true },
        });
        const courierConnectionIds = courierConnections.map((connection) => connection.id);
        if (courierConnectionIds.length > 0) {
          const courierDeliveries = await tx.webhookDelivery.findMany({
            where: { courierConnectionId: { in: courierConnectionIds } },
            select: { id: true },
          });
          const courierDeliveryIds = courierDeliveries.map((delivery) => delivery.id);
          if (courierDeliveryIds.length > 0) {
            await tx.externalPayload.deleteMany({
              where: { webhookDeliveryId: { in: courierDeliveryIds } },
            });
            await tx.webhookDelivery.deleteMany({ where: { id: { in: courierDeliveryIds } } });
          }
        }
        await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
        await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
        await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
        await tx.courierShipment.deleteMany({ where: { storeId } });
        await tx.courierConnection.deleteMany({ where: { storeId } });

        await tx.externalPayload.deleteMany({
          where: {
            OR: [
              ...(syncRunIds.length > 0 ? [{ syncRunId: { in: syncRunIds } }] : []),
              ...(deliveryIds.length > 0 ? [{ webhookDeliveryId: { in: deliveryIds } }] : []),
              { webhookDeliveryId: currentDeliveryId },
            ],
          },
        });

        // The audit history and the team's invitations belong to the store and go with it (append-only otherwise).
        await tx.auditEntry.deleteMany({ where: { storeId } });
        await tx.storeInvitation.deleteMany({ where: { storeId } });
        await tx.shopifyDataRequest.deleteMany({ where: { storeId } });
        // Advisor findings and their schedule hold store-derived evidence. They cascade with the store; deleted here explicitly for clarity.
        await tx.finding.deleteMany({ where: { storeId } });
        await tx.findingGeneration.deleteMany({ where: { storeId } });
        if (deliveryIds.length > 0) {
          await tx.webhookDelivery.deleteMany({ where: { id: { in: deliveryIds } } });
        }
        if (syncRunIds.length > 0) {
          await tx.syncRun.deleteMany({ where: { id: { in: syncRunIds } } });
        }

        // Canonical product/collection mappings are derived store data. Keep their normal RESTRICT
        // Shopify-side FKs so ordinary lifecycle/history cannot silently erase mapping evidence, but
        // a physical privacy purge must remove the mappings before Product/Variant/Collection rows.
        await tx.advertisingCollectionMapping.deleteMany({
          where: {
            OR: [{ collection: { storeId } }, { ad: { account: { storeId } } }],
          },
        });
        await tx.advertisingProductMapping.deleteMany({
          where: {
            OR: [{ product: { storeId } }, { ad: { account: { storeId } } }],
          },
        });

        await tx.adCollectionMapping.deleteMany({
          where: {
            OR: [{ collection: { storeId } }, { ad: { adAccount: { storeId } } }],
          },
        });
        await tx.adProductMapping.deleteMany({
          where: {
            OR: [{ product: { storeId } }, { ad: { adAccount: { storeId } } }],
          },
        });
        await tx.catalogItemVariantMapping.deleteMany({
          where: {
            OR: [{ variant: { storeId } }, { catalogItem: { catalog: { storeId } } }],
          },
        });
        await tx.tikTokAdProductMapping.deleteMany({
          where: {
            OR: [{ product: { storeId } }, { ad: { advertiser: { storeId } } }],
          },
        });
        await tx.tikTokCatalogItemVariantMapping.deleteMany({
          where: {
            OR: [{ variant: { storeId } }, { catalogItem: { catalog: { storeId } } }],
          },
        });

        await tx.metaInsightDaily.deleteMany({ where: { adAccount: { storeId } } });
        await tx.metaAd.deleteMany({ where: { adAccount: { storeId } } });
        await tx.metaCreative.deleteMany({ where: { adAccount: { storeId } } });
        await tx.metaAdSet.deleteMany({ where: { adAccount: { storeId } } });
        await tx.metaCampaign.deleteMany({ where: { adAccount: { storeId } } });
        await tx.metaCatalogItem.deleteMany({ where: { catalog: { storeId } } });
        await tx.metaProductCatalog.deleteMany({ where: { storeId } });
        await tx.metaAdAccount.deleteMany({ where: { storeId } });

        await tx.tikTokInsightDaily.deleteMany({ where: { advertiser: { storeId } } });
        await tx.tikTokAd.deleteMany({ where: { advertiser: { storeId } } });
        await tx.tikTokAdGroup.deleteMany({ where: { advertiser: { storeId } } });
        await tx.tikTokCampaign.deleteMany({ where: { advertiser: { storeId } } });
        await tx.tikTokCatalogItem.deleteMany({ where: { catalog: { storeId } } });
        await tx.tikTokCatalog.deleteMany({ where: { storeId } });
        await tx.tikTokAdvertiser.deleteMany({ where: { storeId } });

        // Google Ads customer staging rows use restrictive store FKs so they must be explicitly
        // removed before deleting the connection/store. Canonical Advertising* rows are owned by
        // the store and follow the canonical cascade policy.
        await tx.googleAdsCustomer.deleteMany({ where: { storeId } });

        // Return-loss rows reference the store (Restrict) and the order (Cascade); remove them explicitly so the store delete cannot be blocked.
        await tx.returnLossCost.deleteMany({ where: { storeId } });
        await tx.returnInspection.deleteMany({ where: { storeId } });
        await tx.returnSetting.deleteMany({ where: { storeId } });
        await tx.monthClosing.deleteMany({ where: { storeId } });
        await tx.payoutMark.deleteMany({ where: { storeId } });
        await tx.vatInvoice.deleteMany({ where: { storeId } });
        await tx.adBillVat.deleteMany({ where: { storeId } });
        // Business Brain context references the store with a restrictive FK, so it is removed explicitly.
        await tx.businessBrainHistory.deleteMany({ where: { storeId } });
        await tx.businessBrainSection.deleteMany({ where: { storeId } });

        // First-party attribution evidence holds a visitor's touches for an order. It cascades; deleted first for clarity.
        await tx.orderAttributionEvidence.deleteMany({ where: { storeId } });

        await tx.orderTracking.deleteMany({ where: { storeId } });
        const orders = await tx.order.findMany({ where: { storeId }, select: { id: true } });
        const orderIds = orders.map((order) => order.id);
        if (orderIds.length > 0) {
          const refunds = await tx.refund.findMany({
            where: { orderId: { in: orderIds } },
            select: { id: true },
          });
          const refundIds = refunds.map((refund) => refund.id);
          if (refundIds.length > 0) {
            await tx.refundLineItem.deleteMany({ where: { refundId: { in: refundIds } } });
            await tx.refund.deleteMany({ where: { id: { in: refundIds } } });
          }
          await tx.orderLineItem.deleteMany({ where: { orderId: { in: orderIds } } });
          await tx.order.deleteMany({ where: { id: { in: orderIds } } });
        }

        // Report snapshots are immutable; only a privacy purge may delete them (see the ReportSnapshot trigger).
        await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
        // Public links and their access logs go first, so no link outlives the snapshot it points at.
        await tx.reportPublicLink.deleteMany({ where: { storeId } });
        await tx.reportSnapshot.deleteMany({ where: { storeId } });

        // Lead times and stock forecasts (AHM-198, AHM-199) point at products, variants and the store with restrictive FKs.
        await tx.inventoryForecastSnapshot.deleteMany({ where: { storeId } });
        await tx.inventoryPlanningOverride.deleteMany({ where: { storeId } });
        await tx.inventoryPlanningHistory.deleteMany({ where: { storeId } });
        await tx.restock.deleteMany({ where: { storeId } });
        // Stock purchases and supplier terms point at the store, and purchase lines at variants, with restrictive FKs.
        // Payments and lines go first, then the purchases they belong to.
        await tx.stockLoss.deleteMany({ where: { storeId } });
        await tx.stockPurchasePayment.deleteMany({ where: { storeId } });
        await tx.stockPurchaseLine.deleteMany({ where: { storeId } });
        await tx.stockPurchase.deleteMany({ where: { storeId } });
        await tx.supplierTerms.deleteMany({ where: { storeId } });
        // The bank balances and cash settings the merchant entered. Balances are append-only except under the purge flag above.
        await tx.cashBalance.deleteMany({ where: { storeId } });
        await tx.cashSettings.deleteMany({ where: { storeId } });
        await tx.inventoryLevelCurrent.deleteMany({ where: { inventoryItem: { storeId } } });
        await tx.inventorySnapshot.deleteMany({ where: { inventoryItem: { storeId } } });
        await tx.inventoryItem.deleteMany({ where: { storeId } });
        await tx.cogsOverride.deleteMany({ where: { storeId } });
        await tx.costItem.deleteMany({ where: { storeId } });
        await tx.shippingCostSetting.deleteMany({ where: { storeId } });
        await tx.paymentFeeRule.deleteMany({ where: { storeId } });
        // Payment gateways (AHM-269) and the courier rate card (AHM-275) also restrict the store delete.
        await tx.paymentGatewayTransaction.deleteMany({ where: { storeId } });
        await tx.paymentGatewayConnection.deleteMany({ where: { storeId } });
        await tx.courierRateCard.deleteMany({ where: { storeId } });
        // Expenses: payments and versions go first, then what they point at.
        await tx.expensePayment.deleteMany({ where: { storeId } });
        await tx.expenseVersion.deleteMany({ where: { storeId } });
        await tx.expense.deleteMany({ where: { storeId } });
        await tx.expenseGroup.deleteMany({ where: { storeId } });
        await tx.expenseDepartment.deleteMany({ where: { storeId } });
        await tx.fixedCost.deleteMany({ where: { storeId } });
        await tx.oneOffExpense.deleteMany({ where: { storeId } });
        await tx.variantCost.deleteMany({ where: { variant: { storeId } } });
        // Price history cascades with the variant and the store; deleted first for clarity.
        await tx.variantPriceChange.deleteMany({ where: { storeId } });
        await tx.variantPriceRecording.deleteMany({ where: { storeId } });
        await tx.productVariant.deleteMany({ where: { storeId } });
        await tx.product.deleteMany({ where: { storeId } });
        await tx.collection.deleteMany({ where: { storeId } });
        await tx.location.deleteMany({ where: { storeId } });

        if (adConnectionIds.length > 0) {
          await tx.adConnection.deleteMany({ where: { id: { in: adConnectionIds } } });
        }
        if (shopifyConnectionId) {
          await tx.shopifyConnection.delete({ where: { id: shopifyConnectionId } });
        }

        await tx.webhookDelivery.update({
          where: { id: currentDeliveryId },
          data: {
            payload: { complianceTopic: 'shop/redact', processed: true },
          },
        });

        await tx.store.delete({ where: { id: storeId } });
        return true;
      },
      PRIVACY_TRANSACTION_OPTIONS,
    );
  }
}
