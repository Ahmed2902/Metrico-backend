import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import { ShopifyPrivacyRepository } from '../../../src/modules/shopify/privacy/shopify-privacy.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;

async function createBaseStore(label: string) {
  const unique = randomUUID();
  return prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${unique}`,
      name: `${label} Store`,
      myshopifyDomain: `${label.toLowerCase()}-${unique}.myshopify.com`,
      currencyCode: 'USD',
      ianaTimezone: 'UTC',
      shopifyConnection: {
        create: {
          status: 'ACTIVE',
          accessTokenCiphertext: 'shopify-token',
          scopes: ['read_orders'],
          apiVersion: '2026-07',
        },
      },
    },
    select: {
      id: true,
      shopifyConnection: { select: { id: true } },
    },
  });
}

describeDatabase('ShopifyPrivacyRepository', () => {
  it('erases customer-linked orders, raw pixel evidence and prior data-request exports', async () => {
    const repository = new ShopifyPrivacyRepository();
    const store = await createBaseStore('privacy-customer');
    const connectionId = store.shopifyConnection!.id;
    const externalOrderId = 'gid://shopify/Order/789';
    const now = new Date('2026-09-06T12:00:00.000Z');

    const order = await prisma.order.create({
      data: {
        storeId: store.id,
        shopifyOrderId: externalOrderId,
        name: '#1001',
        shopifyCreatedAt: now,
        currencyCode: 'USD',
        currentTotalAmount: 125,
      },
    });
    await prisma.storefrontSession.create({
      data: {
        storeId: store.id,
        browserSessionId: 'browser-session-1',
        startedAt: now,
        endedAt: now,
        lastSourceReceivedAt: now,
        eventCount: 1,
        retentionExpiresAt: new Date('2026-12-05T12:00:00.000Z'),
        shopifyOrderExternalId: externalOrderId,
        orderId: order.id,
        orderLinkStatus: 'LINKED',
      },
    });
    await prisma.storefrontEvent.create({
      data: {
        storeId: store.id,
        eventId: 'privacy-event-1',
        eventName: 'CHECKOUT_COMPLETED',
        eventAt: now,
        receivedAt: now,
        sessionId: 'browser-session-1',
        consentState: 'GRANTED',
        shopifyOrderExternalId: externalOrderId,
        retentionExpiresAt: new Date('2026-12-05T12:00:00.000Z'),
      },
    });

    const dataRequestDelivery = await prisma.webhookDelivery.create({
      data: {
        provider: 'SHOPIFY',
        externalDeliveryId: `data-request-${randomUUID()}`,
        shopifyConnectionId: connectionId,
        topic: 'customers/data_request',
        status: 'PROCESSED',
        payload: { processed: true },
      },
    });
    await repository.createDataRequestExport(store.id, dataRequestDelivery.id, [externalOrderId]);

    const redactDelivery = await prisma.webhookDelivery.create({
      data: {
        provider: 'SHOPIFY',
        externalDeliveryId: `customer-redact-${randomUUID()}`,
        shopifyConnectionId: connectionId,
        topic: 'customers/redact',
        status: 'PROCESSING',
        payload: { orders_to_redact: [externalOrderId] },
      },
    });

    const result = await repository.redactCustomerOrders(
      store.id,
      redactDelivery.id,
      [externalOrderId],
    );

    expect(result).toEqual({ ordersDeleted: 1, sessionsDeleted: 1, eventsDeleted: 1 });
    expect(await prisma.order.findUnique({ where: { id: order.id } })).toBeNull();
    expect(
      await prisma.storefrontSession.findFirst({ where: { storeId: store.id } }),
    ).toBeNull();
    expect(await prisma.storefrontEvent.findFirst({ where: { storeId: store.id } })).toBeNull();
    expect(await prisma.shopifyDataRequest.findFirst({ where: { storeId: store.id } })).toBeNull();

    const scrubbed = await prisma.webhookDelivery.findUnique({ where: { id: redactDelivery.id } });
    expect(scrubbed?.payload).toMatchObject({
      complianceTopic: 'customers/redact',
      processed: true,
      ordersDeleted: 1,
    });

    await prisma.webhookDelivery.deleteMany({ where: { shopifyConnectionId: connectionId } });
    await prisma.shopifyConnection.delete({ where: { id: connectionId } });
    await prisma.store.delete({ where: { id: store.id } });
  });

  it('purges canonical mappings, catalog, advertising, provider and Pixel rows while retaining only a scrubbed shop-redact audit', async () => {
    const repository = new ShopifyPrivacyRepository();
    const store = await createBaseStore('privacy-shop');
    const shopifyConnectionId = store.shopifyConnection!.id;
    const now = new Date('2026-09-06T12:00:00.000Z');

    const metaConnection = await prisma.adConnection.create({ data: { provider: 'META',
        storeId: store.id,
        status: 'ACTIVE',
        accessTokenCiphertext: 'meta-token',
        scopes: ['ads_read'],
        apiVersion: 'v26.0',
      },
    });
    const adAccount = await prisma.metaAdAccount.create({
      data: {
        storeId: store.id,
        adConnectionId: metaConnection.id,
        metaAccountId: `act_${randomUUID()}`,
        name: 'Privacy Meta Account',
        currency: 'USD',
      },
    });
    const campaign = await prisma.metaCampaign.create({
      data: {
        adAccountId: adAccount.id,
        metaCampaignId: `campaign-${randomUUID()}`,
        name: 'Privacy Campaign',
      },
    });
    const adSet = await prisma.metaAdSet.create({
      data: {
        adAccountId: adAccount.id,
        campaignId: campaign.id,
        metaAdSetId: `adset-${randomUUID()}`,
        name: 'Privacy Ad Set',
      },
    });
    const ad = await prisma.metaAd.create({
      data: {
        adAccountId: adAccount.id,
        campaignId: campaign.id,
        adSetId: adSet.id,
        metaAdId: `ad-${randomUUID()}`,
        name: 'Privacy Ad',
      },
    });
    await prisma.metaInsightDaily.create({
      data: {
        insightKey: `insight-${randomUUID()}`,
        adAccountId: adAccount.id,
        campaignId: campaign.id,
        adSetId: adSet.id,
        adId: ad.id,
        level: 'AD',
        date: now,
        accountCurrency: 'USD',
      },
    });

    const tiktokConnection = await prisma.adConnection.create({ data: { provider: 'TIKTOK',
        storeId: store.id,
        status: 'ACTIVE',
        accessTokenCiphertext: 'tiktok-token',
        scopes: [],
        apiVersion: 'v1.3',
      },
    });
    const advertiser = await prisma.tikTokAdvertiser.create({
      data: {
        storeId: store.id,
        adConnectionId: tiktokConnection.id,
        advertiserId: `advertiser-${randomUUID()}`,
        name: 'Privacy Advertiser',
      },
    });
    const tikTokCampaign = await prisma.tikTokCampaign.create({
      data: {
        advertiserDbId: advertiser.id,
        tiktokCampaignId: `campaign-${randomUUID()}`,
        name: 'TikTok Campaign',
      },
    });
    const adGroup = await prisma.tikTokAdGroup.create({
      data: {
        advertiserDbId: advertiser.id,
        campaignId: tikTokCampaign.id,
        tiktokAdGroupId: `adgroup-${randomUUID()}`,
        name: 'TikTok Ad Group',
      },
    });
    const tikTokAd = await prisma.tikTokAd.create({
      data: {
        advertiserDbId: advertiser.id,
        campaignId: tikTokCampaign.id,
        adGroupId: adGroup.id,
        tiktokAdId: `ad-${randomUUID()}`,
        name: 'TikTok Ad',
      },
    });
    await prisma.tikTokInsightDaily.create({
      data: {
        insightKey: `tiktok-insight-${randomUUID()}`,
        advertiserDbId: advertiser.id,
        campaignId: tikTokCampaign.id,
        adGroupId: adGroup.id,
        adId: tikTokAd.id,
        level: 'AD',
        date: now,
      },
    });

    const product = await prisma.product.create({
      data: {
        storeId: store.id,
        shopifyProductId: `gid://shopify/Product/${randomUUID()}`,
        title: 'Privacy Product',
        status: 'ACTIVE',
      },
    });
    const variant = await prisma.productVariant.create({
      data: {
        storeId: store.id,
        productId: product.id,
        shopifyVariantId: `gid://shopify/ProductVariant/${randomUUID()}`,
        title: 'Default',
      },
    });
    // Two updates, so the trigger has recorded one price change and when recording started.
    await prisma.productVariant.update({ where: { id: variant.id }, data: { price: 100 } });
    await prisma.productVariant.update({ where: { id: variant.id }, data: { price: 120 } });
    expect(await prisma.variantPriceChange.count({ where: { storeId: store.id } })).toBe(1);
    expect(await prisma.variantPriceRecording.count({ where: { storeId: store.id } })).toBe(1);
    const collection = await prisma.collection.create({
      data: {
        storeId: store.id,
        shopifyCollectionId: `gid://shopify/Collection/${randomUUID()}`,
        title: 'Privacy Collection',
      },
    });
    const location = await prisma.location.create({
      data: {
        storeId: store.id,
        shopifyLocationId: `gid://shopify/Location/${randomUUID()}`,
        name: 'Privacy Location',
      },
    });
    const inventoryItem = await prisma.inventoryItem.create({
      data: {
        storeId: store.id,
        variantId: variant.id,
        shopifyInventoryItemId: `gid://shopify/InventoryItem/${randomUUID()}`,
      },
    });
    await prisma.inventoryLevelCurrent.create({
      data: { inventoryItemId: inventoryItem.id, locationId: location.id, available: 4 },
    });

    const canonicalAccount = await prisma.advertisingAccount.create({
      data: {
        storeId: store.id,
        provider: 'META',
        providerEntityId: `canonical-act-${randomUUID()}`,
        name: 'Canonical privacy account',
        currency: 'USD',
      },
    });
    const canonicalCampaign = await prisma.advertisingCampaign.create({
      data: {
        accountId: canonicalAccount.id,
        providerEntityId: `canonical-campaign-${randomUUID()}`,
        name: 'Canonical privacy campaign',
      },
    });
    const canonicalGroup = await prisma.advertisingGroup.create({
      data: {
        accountId: canonicalAccount.id,
        campaignId: canonicalCampaign.id,
        providerEntityId: `canonical-group-${randomUUID()}`,
        kind: 'AD_SET',
        name: 'Canonical privacy group',
      },
    });
    const canonicalAd = await prisma.advertisingAd.create({
      data: {
        accountId: canonicalAccount.id,
        campaignId: canonicalCampaign.id,
        groupId: canonicalGroup.id,
        providerEntityId: `canonical-ad-${randomUUID()}`,
        name: 'Canonical privacy ad',
      },
    });
    const canonicalProductMapping = await prisma.advertisingProductMapping.create({
      data: {
        adId: canonicalAd.id,
        productId: product.id,
        variantId: variant.id,
        source: 'MANUAL',
        confidence: 1,
        isMerchantConfirmed: true,
      },
    });
    const canonicalCollectionMapping = await prisma.advertisingCollectionMapping.create({
      data: {
        adId: canonicalAd.id,
        collectionId: collection.id,
        source: 'MANUAL',
        confidence: 1,
        isMerchantConfirmed: true,
      },
    });

    const order = await prisma.order.create({
      data: {
        storeId: store.id,
        shopifyOrderId: `gid://shopify/Order/${randomUUID()}`,
        name: '#2001',
        shopifyCreatedAt: now,
        currencyCode: 'USD',
      },
    });
    await prisma.paymentFeeRule.create({
      data: { storeId: store.id, gatewayKey: 'paymob', displayName: 'Paymob', version: 1, percent: 2, fixedAmount: 1, currencyCode: 'USD', effectiveFrom: now },
    });
    await prisma.orderPaymentGateway.create({ data: { storeId: store.id, orderId: order.id, gatewayKey: 'paymob', gatewayName: 'Paymob' } });
    await prisma.paymentFeeActual.create({
      data: { storeId: store.id, orderId: order.id, sourceId: 'bt-1', feeAmount: 3, currencyCode: 'USD', occurredAt: now },
    });
    await prisma.fixedCost.create({
      data: { storeId: store.id, costKey: randomUUID(), version: 1, name: 'Rent', category: 'OPERATIONS', amount: 100, currencyCode: 'USD', startMonth: '2026-01' },
    });
    await prisma.oneOffExpense.create({ data: { storeId: store.id, name: 'Shoot', category: 'MARKETING', amount: 50, currencyCode: 'USD', expenseDate: '2026-01-15' } });
    const returnInspection = await prisma.returnInspection.create({ data: { storeId: store.id, orderId: order.id, condition: 'LOST' } });
    const returnLossCost = await prisma.returnLossCost.create({
      data: { storeId: store.id, orderId: order.id, eventId: `ret-${randomUUID()}`, component: 'HANDLING', amount: 5, currencyCode: 'USD', source: 'MERCHANT_ENTERED', reference: 'INV', evidenced: true },
    });
    await prisma.storefrontEvent.create({
      data: {
        storeId: store.id,
        eventId: `event-${randomUUID()}`,
        eventName: 'PAGE_VIEW',
        eventAt: now,
        consentState: 'GRANTED',
        retentionExpiresAt: new Date('2026-12-05T12:00:00.000Z'),
      },
    });

    await prisma.finding.create({ data: { storeId: store.id, key: 'fnd_purge', ruleId: 'creative_fatigue_symptoms', area: 'ADS', subjectType: 'CREATIVE', payload: {}, firstSeenAt: new Date(), lastSeenAt: new Date() } });
    await prisma.findingGeneration.create({ data: { storeId: store.id } });
    await prisma.businessBrainSection.create({ data: { storeId: store.id, section: 'GOALS', value: { targetRoas: 3 }, version: 1 } });
    await prisma.businessBrainHistory.create({ data: { storeId: store.id, section: 'GOALS', version: 1, value: { targetRoas: 3 } } });

    const syncRun = await prisma.syncRun.create({
      data: {
        provider: 'SHOPIFY',
        shopifyConnectionId,
        resourceType: 'PrivacyFixture',
        apiVersion: '2026-07',
        status: 'SUCCEEDED',
      },
    });
    const oldDelivery = await prisma.webhookDelivery.create({
      data: {
        provider: 'SHOPIFY',
        externalDeliveryId: `old-${randomUUID()}`,
        shopifyConnectionId,
        topic: 'products/update',
        status: 'PROCESSED',
        payload: { id: 'provider-data' },
      },
    });
    const redactDelivery = await prisma.webhookDelivery.create({
      data: {
        provider: 'SHOPIFY',
        externalDeliveryId: `shop-redact-${randomUUID()}`,
        shopifyConnectionId,
        topic: 'shop/redact',
        status: 'PROCESSING',
        payload: { shop_domain: 'sensitive-merchant-state' },
      },
    });
    const externalPayload = await prisma.externalPayload.create({
      data: {
        provider: 'SHOPIFY',
        resourceType: 'PrivacyFixture',
        apiVersion: '2026-07',
        payload: { raw: 'provider-data' },
        syncRunId: syncRun.id,
        webhookDeliveryId: oldDelivery.id,
      },
    });

    // Cost, region and shipping-source rows (AHM-179, AHM-192, AHM-180) hold restrictive store FKs and must go too.
    await prisma.orderRegion.create({ data: { storeId: store.id, orderId: order.id, status: 'MATCHED', method: 'PROVINCE_CODE', regionKey: 'EG-C' } });
    await prisma.cogsOverride.create({ data: { storeId: store.id, scopeType: 'VARIANT', scopeId: variant.id, amount: 10, currencyCode: 'USD', effectiveFrom: now } });
    await prisma.costItem.create({
      data: { storeId: store.id, itemKey: randomUUID(), version: 1, name: 'Box', category: 'OTHER', basis: 'PER_ORDER', amount: 5, currencyCode: 'USD', effectiveFrom: now },
    });
    const shippingSetting = await prisma.shippingCostSetting.create({
      data: { storeId: store.id, source: 'MERCHANT_RULE', defaultAmount: 40, currencyCode: 'USD', effectiveFrom: now, rates: { create: [{ regionKey: 'EG-C', amount: 30 }] } },
    });

    // Inventory planning and forecasts, payment gateways and the courier rate card restrict the store delete too.
    await prisma.inventoryPlanningOverride.create({ data: { storeId: store.id, productId: product.id, leadTimeDays: 10 } });
    await prisma.inventoryPlanningOverride.create({ data: { storeId: store.id, variantId: variant.id, supplierName: 'Supplier' } });
    await prisma.inventoryPlanningHistory.create({ data: { storeId: store.id, scope: 'VARIANT', variantId: variant.id, after: { supplierName: 'Supplier' } } });
    await prisma.inventoryForecastSnapshot.create({ data: { storeId: store.id, variantId: variant.id, date: new Date('2026-03-08'), state: 'NO_DEMAND', leadTimeDays: 14, safetyBufferDays: 7 } });
    const gateway = await prisma.paymentGatewayConnection.create({ data: { storeId: store.id, provider: 'PAYMOB', credentialCiphertext: 'x', webhookToken: randomUUID() } });
    await prisma.paymentGatewayTransaction.create({
      data: { storeId: store.id, connectionId: gateway.id, provider: 'PAYMOB', providerTransactionId: 'tx-1', status: 'PAID', kind: 'CARD', amount: 100, currencyCode: 'USD', occurredAt: now, matchStatus: 'MATCHED', orderId: order.id },
    });
    const rateCard = await prisma.courierRateCard.create({ data: { storeId: store.id, currencyCode: 'USD', deliveryFee: 5, effectiveFrom: now, regions: { create: [{ regionKey: 'EG-C', deliveryFee: 4 }] } } });

    // Report snapshots (AHM-215) are immutable and chained; only the privacy purge may remove them, in one statement.
    const report = { storeId: store.id, type: 'MONEY_SUMMARY', periodFrom: new Date('2026-03-02'), periodTo: new Date('2026-03-08'), timezone: 'UTC', completeness: 'COMPLETE' as const, missing: [], sources: [], content: {}, courierMode: 'none', versions: {}, contractVersion: 1 };
    const firstReport = await prisma.reportSnapshot.create({ data: { ...report, version: 1 } });
    await prisma.reportSnapshot.create({ data: { ...report, version: 2, supersedesId: firstReport.id, correctionReason: 'fix' } });
    // A public link and its access log (AHM-218) must not outlive the snapshot they point at.
    const publicLink = await prisma.reportPublicLink.create({ data: { storeId: store.id, reportId: firstReport.id, tokenHash: `h-${firstReport.id}` } });
    await prisma.reportLinkAccess.create({ data: { linkId: publicLink.id, event: 'VIEWED', country: 'EG' } });

    expect(await repository.purgeStore(store.id, redactDelivery.id)).toBe(true);

    expect(await prisma.inventoryPlanningOverride.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.inventoryPlanningHistory.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.inventoryForecastSnapshot.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.paymentGatewayTransaction.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.paymentGatewayConnection.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.courierRateCardRegion.count({ where: { cardId: rateCard.id } })).toBe(0);
    expect(await prisma.courierRateCard.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.reportSnapshot.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.reportPublicLink.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.reportLinkAccess.count({ where: { linkId: publicLink.id } })).toBe(0);
    expect(await prisma.paymentFeeRule.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.orderPaymentGateway.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.paymentFeeActual.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.shippingCostSetting.findUnique({ where: { id: shippingSetting.id } })).toBeNull();
    expect(await prisma.shippingCostRegionRate.count({ where: { settingId: shippingSetting.id } })).toBe(0);
    expect(await prisma.orderRegion.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.cogsOverride.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.costItem.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.variantPriceChange.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.variantPriceRecording.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.advertisingProductMapping.findUnique({ where: { id: canonicalProductMapping.id } })).toBeNull();
    expect(await prisma.advertisingCollectionMapping.findUnique({ where: { id: canonicalCollectionMapping.id } })).toBeNull();
    expect(await prisma.advertisingAd.findUnique({ where: { id: canonicalAd.id } })).toBeNull();
    expect(await prisma.advertisingGroup.findUnique({ where: { id: canonicalGroup.id } })).toBeNull();
    expect(await prisma.advertisingCampaign.findUnique({ where: { id: canonicalCampaign.id } })).toBeNull();
    expect(await prisma.advertisingAccount.findUnique({ where: { id: canonicalAccount.id } })).toBeNull();
    expect(await prisma.productVariant.findUnique({ where: { id: variant.id } })).toBeNull();
    expect(await prisma.collection.findUnique({ where: { id: collection.id } })).toBeNull();
    expect(await prisma.product.findUnique({ where: { id: product.id } })).toBeNull();
    expect(await prisma.store.findUnique({ where: { id: store.id } })).toBeNull();
    expect(await prisma.shopifyConnection.findUnique({ where: { id: shopifyConnectionId } })).toBeNull();
    expect(await prisma.adConnection.findUnique({ where: { id: metaConnection.id } })).toBeNull();
    expect(await prisma.adConnection.findUnique({ where: { id: tiktokConnection.id } })).toBeNull();
    expect(await prisma.order.findUnique({ where: { id: order.id } })).toBeNull();
    expect(await prisma.finding.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.findingGeneration.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.businessBrainSection.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.businessBrainHistory.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.returnInspection.findUnique({ where: { id: returnInspection.id } })).toBeNull();
    expect(await prisma.returnLossCost.findUnique({ where: { id: returnLossCost.id } })).toBeNull();
    expect(await prisma.storefrontEvent.findFirst({ where: { storeId: store.id } })).toBeNull();
    expect(await prisma.externalPayload.findUnique({ where: { id: externalPayload.id } })).toBeNull();
    expect(await prisma.webhookDelivery.findUnique({ where: { id: oldDelivery.id } })).toBeNull();

    const audit = await prisma.webhookDelivery.findUnique({ where: { id: redactDelivery.id } });
    expect(audit?.shopifyConnectionId).toBeNull();
    expect(audit?.payload).toEqual({ complianceTopic: 'shop/redact', processed: true });

    await prisma.webhookDelivery.delete({ where: { id: redactDelivery.id } });
  });

  it('purges courier connections, shipments, history and webhook inbox rows with the store (shop/redact)', async () => {
    const store = await createBaseStore('Courier');
    const repository = new ShopifyPrivacyRepository();
    const order = await prisma.order.create({
      data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: new Date(), currencyCode: 'EGP' },
    });
    const connection = await prisma.courierConnection.create({
      data: { storeId: store.id, provider: 'BOSTA', credentialCiphertext: 'x', webhookToken: randomUUID() },
    });
    const shipment = await prisma.courierShipment.create({
      data: { storeId: store.id, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), linkedOrderId: order.id },
    });
    await prisma.courierShipmentEvent.create({
      data: { storeId: store.id, shipmentId: shipment.id, occurredAt: new Date(), status: 'DELIVERED', source: 'WEBHOOK', rawType: 'SEND', rawState: '45' },
    });
    await prisma.courierShipmentOrderLink.create({
      data: { storeId: store.id, shipmentId: shipment.id, orderId: order.id, action: 'LINKED', method: 'AUTO_EXACT' },
    });
    const inbox = await prisma.webhookDelivery.create({
      data: { provider: 'BOSTA', externalDeliveryId: randomUUID(), topic: 'delivery.state', payload: {}, courierConnectionId: connection.id },
    });
    const redact = await prisma.webhookDelivery.create({
      data: { provider: 'SHOPIFY', externalDeliveryId: randomUUID(), topic: 'shop/redact', payload: { shop: 'x' }, shopifyConnectionId: store.shopifyConnection!.id },
    });

    expect(await repository.purgeStore(store.id, redact.id)).toBe(true);

    expect(await prisma.courierConnection.findUnique({ where: { id: connection.id } })).toBeNull();
    expect(await prisma.courierShipment.findUnique({ where: { id: shipment.id } })).toBeNull();
    expect(await prisma.courierShipmentEvent.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.courierShipmentOrderLink.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.webhookDelivery.findUnique({ where: { id: inbox.id } })).toBeNull();
    expect(await prisma.store.findUnique({ where: { id: store.id } })).toBeNull();
    await prisma.webhookDelivery.delete({ where: { id: redact.id } });
  });

  it('purges stock purchases, their lines and payments, and supplier terms with the store (shop/redact)', async () => {
    const store = await createBaseStore('Purchases');
    const other = await createBaseStore('PurchasesOther');
    const unique = randomUUID();
    const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Shirt', status: 'ACTIVE' } });
    const variant = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${unique}`, title: 'Default' } });
    const purchase = async (storeId: string, variantId: string | null) => {
      const row = await prisma.stockPurchase.create({ data: { storeId, status: 'ORDERED', orderDate: '2026-03-01', currencyCode: 'USD' } });
      await prisma.stockPurchaseLine.create({ data: { storeId, purchaseId: row.id, position: 0, title: 'Shirt', units: 5, variantId } });
      await prisma.stockPurchasePayment.create({ data: { storeId, purchaseId: row.id, position: 0, label: 'OTHER', amount: 10 } });
      return row;
    };
    await purchase(store.id, variant.id);
    const kept = await purchase(other.id, null);
    await prisma.supplierTerms.create({ data: { storeId: store.id, supplierKey: 'a', supplierName: 'A', depositPercent: 30, balanceDue: 'ON_ORDER' } });
    const redact = await prisma.webhookDelivery.create({ data: { provider: 'SHOPIFY', externalDeliveryId: randomUUID(), topic: 'shop/redact', payload: { shop: 'x' }, shopifyConnectionId: store.shopifyConnection!.id } });

    expect(await new ShopifyPrivacyRepository().purgeStore(store.id, redact.id)).toBe(true);

    const where = { storeId: store.id };
    expect(await prisma.stockPurchase.count({ where })).toBe(0);
    expect(await prisma.stockPurchaseLine.count({ where })).toBe(0);
    expect(await prisma.stockPurchasePayment.count({ where })).toBe(0);
    expect(await prisma.supplierTerms.count({ where })).toBe(0);
    expect(await prisma.store.findUnique({ where: { id: store.id } })).toBeNull();
    expect(await prisma.stockPurchase.findUnique({ where: { id: kept.id } })).not.toBeNull();

    await prisma.stockPurchase.delete({ where: { id: kept.id } });
    await prisma.shopifyConnection.deleteMany({ where: { storeId: other.id } });
    await prisma.store.delete({ where: { id: other.id } });
    await prisma.webhookDelivery.delete({ where: { id: redact.id } });
  });

  it('purges the append-only cash balances and the cash settings with the store (shop/redact)', async () => {
    const store = await createBaseStore('Cash');
    const other = await createBaseStore('CashOther');
    for (const storeId of [store.id, other.id]) {
      await prisma.cashSettings.create({ data: { storeId, codPayoutDelayDays: 7, currencyCode: 'USD' } });
      await prisma.cashBalance.create({ data: { storeId, amount: 1000, currencyCode: 'USD', asOfDate: '2026-03-01' } });
    }
    const redact = await prisma.webhookDelivery.create({ data: { provider: 'SHOPIFY', externalDeliveryId: randomUUID(), topic: 'shop/redact', payload: { shop: 'x' }, shopifyConnectionId: store.shopifyConnection!.id } });

    expect(await new ShopifyPrivacyRepository().purgeStore(store.id, redact.id)).toBe(true);

    expect(await prisma.cashBalance.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.cashSettings.count({ where: { storeId: store.id } })).toBe(0);
    expect(await prisma.cashBalance.count({ where: { storeId: other.id } })).toBe(1);

    await prisma.shopifyConnection.deleteMany({ where: { storeId: other.id } });
    await prisma.store.delete({ where: { id: other.id } });
    await prisma.webhookDelivery.delete({ where: { id: redact.id } });
  });
});
