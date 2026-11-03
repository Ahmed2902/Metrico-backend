import { prisma } from '../../lib/prisma.js';
import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import { recoveryEnabled, recoveryPreviewEnabled } from './recovery-policy.js';
import { ConversionDeliveryRepository } from './conversion-delivery.repository.js';
import { purchaseEligibility, readPurchaseFacts } from './purchase-policy.js';
import { deliveryDeadline } from './delivery-policy.js';
import { ShopifyRepository } from '../shopify/shopify.repository.js';
import { ShopifyApiService } from '../shopify/shared/shopify-api.service.js';
import { ShopifyAuthService } from '../shopify/shared/shopify-auth.service.js';
import { serverPixelTransportReadiness } from '../shopify/server-pixel/server-pixel-transport.service.js';

const repository = new ShopifyRepository();
const api = new ShopifyApiService(repository);
const auth = new ShopifyAuthService(repository, api);
const serverScopes = [
  'read_pixels',
  'write_pixels',
  'read_customer_events',
  'read_server_pixels',
  'write_server_pixels',
];

export function requireRecoveryPreview(storeId: string) {
  if (!recoveryPreviewEnabled(storeId)) throw new AppError('Not found', 404, 'NOT_FOUND');
}

// Read-only operator preflight: no scopes are requested, pixels created or events sent.
export async function recoveryReadiness(storeId: string) {
  requireRecoveryPreview(storeId);
  const [connection, pixel, destinations] = await Promise.all([
    prisma.shopifyConnection.findUnique({
      where: { storeId },
      include: { store: { select: { myshopifyDomain: true } } },
    }),
    prisma.pixelInstallation.findUnique({
      where: { storeId },
      select: { status: true, lastEventAt: true },
    }),
    prisma.conversionDestination.findMany({
      where: { storeId },
      select: {
        id: true,
        provider: true,
        status: true,
        accessTokenCiphertext: true,
        configJson: true,
      },
    }),
  ]);
  const missingScopes = serverScopes.filter((scope) => !connection?.scopes.includes(scope));
  let serverPixelStatus = !env.SHOPIFY_SERVER_PIXELS_APPROVED
    ? 'APPROVAL_REQUIRED'
    : connection?.status !== 'ACTIVE'
      ? 'SHOPIFY_CONNECTION_REQUIRED'
      : missingScopes.length
        ? 'SCOPES_REQUIRED'
        : 'NOT_CONFIGURED';
  if (
    env.SHOPIFY_SERVER_PIXELS_APPROVED &&
    connection?.status === 'ACTIVE' &&
    !missingScopes.length
  ) {
    try {
      const accessToken = await auth.resolveAccessToken(
        connection.store.myshopifyDomain,
        connection,
      );
      const data = await api.requestAdminGraphql<{
        serverPixel?: { status?: string | null } | null;
      }>({
        shop: connection.store.myshopifyDomain,
        accessToken,
        apiVersion: connection.apiVersion,
        connectionId: connection.id,
        query: 'query MetricoRecoveryServerPixel { serverPixel { status } }',
      });
      serverPixelStatus = data.serverPixel?.status ?? 'NOT_CONFIGURED';
    } catch {
      // Provider errors may echo credentials or fields. Return a fixed diagnostic.
      serverPixelStatus = 'ACCESS_CHECK_FAILED';
    }
  }
  return {
    recoveryEnabled: recoveryEnabled(storeId),
    deliveryEnabled: env.CONVERSION_DELIVERY_ENABLED,
    shopify: {
      connected: connection?.status === 'ACTIVE',
      orderAccess: connection?.scopes.includes('read_orders') ?? false,
    },
    browserPixel: pixel,
    protectedMatching: {
      approved: env.SHOPIFY_ENHANCED_MATCHING_APPROVED,
      fields: env.SHOPIFY_ENHANCED_MATCHING_FIELDS,
    },
    serverPixels: {
      ...serverPixelTransportReadiness(storeId, connection?.installedAt),
      status: serverPixelStatus,
      missingScopes,
      ingestionReady: false,
      blocker: 'APPROVED_TRANSPORT_AND_EVENT_CONTRACT_REQUIRED',
    },
    destinations: destinations.map((d) => {
      const config = d.configJson as Record<string, unknown> | null;
      return {
        id: d.id,
        provider: d.provider,
        active: d.status === 'ACTIVE',
        credentialConfigured: Boolean(d.accessTokenCiphertext || config?.authSource),
        mode: config?.deliveryMode ?? 'LIVE',
        enhancedMatching: config?.enhancedMatching === true,
        overlapConfirmed: config?.overlapPolicy === 'STRIDE_EXCLUSIVE',
      };
    }),
    interpretation:
      'Configuration and access checks only. Credentials, live platform matching and attribution are not verified by this preflight.',
  };
}

// Explain the actual candidate/queue path without returning identifiers, URLs or customer data.
export async function purchaseRecoveryPreview(storeId: string, orderId: string) {
  requireRecoveryPreview(storeId);
  const order = await prisma.order.findFirst({
    where: { id: orderId, storeId },
    select: {
      id: true,
      isTest: true,
      cancelledAt: true,
      sourceName: true,
      isB2B: true,
      processedAt: true,
      shopifyCreatedAt: true,
      purchaseFacts: true,
    },
  });
  if (!order) throw new AppError('Order not found in this store', 404, 'ORDER_NOT_FOUND');
  const connection = await prisma.shopifyConnection.findUnique({
    where: { storeId },
    select: { status: true, installedAt: true },
  });
  const [[candidate], destinations, deliveries] = await Promise.all([
    new ConversionDeliveryRepository().findPurchaseCandidates(1, orderId, order.isTest, storeId),
    prisma.conversionDestination.findMany({
      where: { storeId, status: 'ACTIVE' },
      select: { provider: true },
    }),
    prisma.conversionDelivery.findMany({
      where: { storeId, sourceOrderId: orderId, isTestDelivery: order.isTest },
      select: {
        provider: true,
        status: true,
        reasonCode: true,
        attempts: true,
        deliveredAt: true,
        nextAttemptAt: true,
        matchCoverage: true,
      },
    }),
  ]);
  const facts = readPurchaseFacts(order.purchaseFacts);
  const reason =
    connection?.status !== 'ACTIVE'
      ? 'SHOPIFY_CONNECTION_REQUIRED'
      : purchaseEligibility({
          sourceName: order.sourceName,
          isB2B: order.isB2B,
          cancelledAt: order.cancelledAt,
          isTest: order.isTest,
          testOnly: order.isTest,
          checkoutLinked: Boolean(candidate),
          installedAt: connection.installedAt,
          facts,
        });
  return {
    orderId: order.id,
    isTest: order.isTest,
    candidateFound: Boolean(candidate),
    eligibility: reason ?? 'ELIGIBLE',
    evidence: {
      linkedAndPermitted: Boolean(candidate?.sourceEventId),
      routing: candidate?.routing?.reason ?? 'NOT_EVALUATED',
    },
    channels: (['META', 'TIKTOK', 'GOOGLE_ADS'] as const).map((provider) => ({
      provider,
      destinationActive: destinations.some((d) => d.provider === provider),
      paidTouchEligible: candidate?.routing?.eligibleProviders.includes(provider) ?? false,
      withinDeliveryWindow:
        deliveryDeadline(provider, order.processedAt ?? order.shopifyCreatedAt) > new Date(),
      deliveries: deliveries.filter((d) => d.provider === provider),
      platformMatch: 'NOT_VERIFIED',
      attribution: 'NOT_VERIFIED',
    })),
    interpretation:
      'A missing candidate can mean unavailable, expired, revoked or unlinked evidence. It is not proof of an ad blocker. Provider acceptance is not successful matching or attribution.',
  };
}
