import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../errors/app-error.js';
import { env } from '../../config/env.js';
import { makeMetaService } from './make.service.js';
import { USER_FIELDS } from './make.blueprints.js';
import { metaUserData } from '../conversion-delivery/matching.js';
import { metaCustomData } from '../conversion-delivery/conversion-content.js';
import { assertCanonicalPurchase } from '../conversion-delivery/providers/conversion-event.validation.js';
import { ConversionProviderError } from '../conversion-delivery/providers/conversion-provider.error.js';
import type {
  BeforeConversionSend,
  DeliveryClaim,
  ProviderDeliveryResult,
} from '../conversion-delivery/conversion-delivery.types.js';

export function makeCapiPayload(claim: DeliveryClaim) {
  assertCanonicalPurchase(claim);
  const names: Record<string, string> = {
    PAGE_VIEW: 'PageView',
    PRODUCT_VIEW: 'ViewContent',
    ADD_TO_CART: 'AddToCart',
    BEGIN_CHECKOUT: 'InitiateCheckout',
    PURCHASE: 'Purchase',
  };
  const eventName = names[claim.eventName];
  if (!eventName)
    throw new ConversionProviderError('Unsupported Meta event', false, 'META_EVENT_UNSUPPORTED');
  const matching = metaUserData(
    claim.match ?? {},
    claim.clickId,
    claim.attributionEventAt ?? claim.eventAt,
  );
  // The native Make module's treatment of pre-hashed customer fields is not verified.
  // Do not double-hash or release raw customer details. Browser matching works independently.
  const userData = Object.fromEntries(
    USER_FIELDS.filter((k) => typeof matching[k] === 'string').map((k) => [k, matching[k]]),
  );
  if (!userData.fbc && !userData.fbp && !(userData.client_ip_address && userData.client_user_agent))
    throw new ConversionProviderError(
      'No permitted browser matching identifier is available',
      false,
      'META_CAPI_MATCH_ID_MISSING',
    );
  if (!claim.eventSourceUrl || !userData.client_user_agent)
    throw new ConversionProviderError(
      'A captured page URL and browser user agent are required',
      false,
      'META_CAPI_WEBSITE_CONTEXT_MISSING',
    );
  const custom = metaCustomData(claim);
  return {
    mode: 'LIVE',
    advertising_permitted: true,
    event_name: eventName,
    event_id: claim.eventKey,
    event_time: claim.eventAt.toISOString(),
    event_source_url: claim.eventSourceUrl,
    user_data: userData,
    ...(custom.value !== undefined ? { value: custom.value } : {}),
    ...(custom.currency ? { currency: custom.currency } : {}),
    ...(custom.order_id ? { order_id: custom.order_id } : {}),
    custom_data: Object.entries(custom)
      .filter(([k]) => !['value', 'currency', 'order_id'].includes(k))
      .map(([name, value]) => ({ name, value })),
  };
}

export function assertMakeAcknowledgement(output: Record<string, unknown>, eventId: string) {
  if (output.event_id !== eventId || Number(output.events_received) !== 1)
    throw new ConversionProviderError(
      'Make did not return a matching Meta acknowledgement for this event',
      true,
      'MAKE_ACK_MISSING',
      3_600_000,
    );
  return { providerRequestId: typeof output.fbtrace_id === 'string' ? output.fbtrace_id : null };
}

export async function deliverMakeMeta(
  claim: DeliveryClaim,
  beforeSend: BeforeConversionSend,
): Promise<ProviderDeliveryResult> {
  const payload = makeCapiPayload(claim);
  try {
    const c = await makeMetaService.connection(claim.storeId);
    if (
      !c.capiEnabled ||
      !c.verifiedAt ||
      !c.capiTestedAt ||
      c.pixelId !== claim.destination.externalId
    )
      throw new ConversionProviderError(
        'Make sharing is paused or the destination has changed',
        true,
        'CONVERSION_CONNECTION_REAUTH_REQUIRED',
      );
    await makeMetaService.reserve(claim.storeId, 'capi', c.dailyEventLimit);
    // Configuration reads do not execute Make modules. Validate the binding immediately
    // before sending customer/browser evidence, including after a merchant edits the scenario.
    const binding = await makeMetaService.verifyScenario(c, 'capi');
    if (binding.pixelId !== c.pixelId || !binding.active)
      throw new AppError(
        'Activate and verify your own CAPI scenario first.',
        409,
        'MAKE_CAPI_INACTIVE',
      );
    // Re-read after the asynchronous checks. Disconnect and asset changes invalidate this run.
    const current = await makeMetaService.connection(claim.storeId);
    if (current.revision !== c.revision || !current.capiEnabled)
      throw new ConversionProviderError(
        'Make was disconnected or changed',
        true,
        'CONVERSION_CONNECTION_REAUTH_REQUIRED',
      );
    await beforeSend();
    return assertMakeAcknowledgement(
      await makeMetaService.client(current).run(current.capiScenarioId!, payload),
      claim.eventKey,
    );
  } catch (error) {
    if (error instanceof ConversionProviderError) throw error;
    if (error instanceof AppError)
      throw new ConversionProviderError(
        error.message,
        true,
        error.code === 'MAKE_DAILY_LIMIT'
          ? 'MAKE_DAILY_LIMIT'
          : error.code === 'MAKE_RESULT_UNKNOWN'
            ? 'MAKE_RESULT_UNKNOWN'
            : 'CONVERSION_CONNECTION_REAUTH_REQUIRED',
        error.code === 'MAKE_DAILY_LIMIT' ? 86_400_000 : 3_600_000,
      );
    throw new ConversionProviderError(
      'Make conversion delivery failed',
      true,
      'MAKE_RESULT_UNKNOWN',
      3_600_000,
    );
  }
}

export async function testMakeCapi(storeId: string, testEventCode: string) {
  z.string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{3,100}$/)
    .parse(testEventCode);
  if (!env.CONVERSION_DELIVERY_ENABLED)
    throw new AppError(
      'Conversion sharing is paused by the deployment setting.',
      409,
      'CONVERSION_SHARING_PAUSED',
    );
  const c = await makeMetaService.connection(storeId);
  await makeMetaService.requireShopify(storeId);
  if (!c.verifiedAt || !c.pixelId)
    throw new AppError('Verify your own Meta assets before testing.', 409, 'MAKE_VERIFY_REQUIRED');
  const binding = await makeMetaService.verifyScenario(c, 'capi');
  if (binding.pixelId !== c.pixelId || !binding.active)
    throw new AppError(
      'Activate the verified on-demand CAPI scenario in Make.',
      409,
      'MAKE_CAPI_INACTIVE',
    );
  const store = await prisma.store.findUniqueOrThrow({
    where: { id: storeId },
    select: { myshopifyDomain: true },
  });
  await makeMetaService.reserve(storeId, 'capi', Math.min(5, c.dailyEventLimit));
  const eventId = `metrico:make:synthetic:${storeId}:${new Date().toISOString().slice(0, 10)}`;
  const current = await makeMetaService.connection(storeId);
  if (current.revision !== c.revision)
    throw new AppError('The Make connection changed. Verify again.', 409, 'MAKE_VERIFY_REQUIRED');
  const output = await makeMetaService.client(current).run(current.capiScenarioId!, {
    mode: 'TEST',
    test_event_code: testEventCode,
    advertising_permitted: false,
    event_name: 'PageView',
    event_id: eventId,
    event_time: new Date().toISOString(),
    event_source_url: `https://${store.myshopifyDomain}/`,
    user_data: { client_user_agent: 'MetricoMakeSyntheticTest/1.0' },
    custom_data: [],
  });
  const ack = assertMakeAcknowledgement(output, eventId);
  const saved = await prisma.makeMetaConnection.updateMany({
    where: { storeId, revision: c.revision, apiTokenCiphertext: { not: null } },
    data: { capiTestedAt: new Date(), lastError: null },
  });
  if (!saved.count)
    throw new AppError('The Make connection changed while testing.', 409, 'MAKE_VERIFY_REQUIRED');
  return {
    ok: true,
    eventId,
    eventsReceived: 1,
    ...ack,
    notice:
      'Find this synthetic PageView in Meta Test Events. Test codes are never saved or used for live traffic.',
  };
}
