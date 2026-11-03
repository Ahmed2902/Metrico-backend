import { z } from 'zod';
import { env } from '../../../config/env.js';
import { prisma } from '../../../lib/prisma.js';
import { AppError } from '../../../errors/app-error.js';
import { SERVER_PIXEL_PUSH_PATH, type ServerPixelBinding } from './server-pixel.config.js';

const stamp = z.iso.datetime({ offset: true });
const messageSchema = z.object({
  subscription: z.string().max(512),
  deliveryAttempt: z.number().int().positive().optional(),
  message: z.object({
    messageId: z
      .string()
      .regex(/^\d{1,128}$/)
      .optional(),
    message_id: z
      .string()
      .regex(/^\d{1,128}$/)
      .optional(),
    publishTime: stamp.optional(),
    publish_time: stamp.optional(),
    data: z
      .string()
      .min(4)
      .max(174_764)
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
    attributes: z.record(z.string().max(256), z.string().max(4096)).optional(),
    orderingKey: z.string().max(1024).optional(),
  }),
});

export function serverPixelAudience(storeId: string) {
  const url = new URL(`${SERVER_PIXEL_PUSH_PATH}/${storeId}`, env.APP_URL);
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new AppError(
      'Push transport requires a public HTTPS backend URL',
      503,
      'SERVER_PIXEL_TRANSPORT_NOT_CONFIGURED',
    );
  return url.href;
}

export function requireServerPixelBinding(storeId: string) {
  if (
    !env.SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED ||
    !env.SHOPIFY_SERVER_PIXELS_APPROVED ||
    !env.CONVERSION_RECOVERY_STORE_IDS.includes(storeId)
  )
    throw new AppError('Not found', 404, 'NOT_FOUND');
  const binding = env.SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS.find((b) => b.storeId === storeId);
  if (!binding)
    throw new AppError(
      'Push transport is not configured',
      503,
      'SERVER_PIXEL_TRANSPORT_NOT_CONFIGURED',
    );
  return binding;
}

export function serverPixelTransportReadiness(storeId: string, installedAt?: Date) {
  const binding = env.SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS.find((b) => b.storeId === storeId);
  return {
    transportBoundaryImplemented: true,
    transportEnabled: env.SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED,
    bindingConfigured: Boolean(binding),
    installationBound: Boolean(
      binding && installedAt && +new Date(binding.installedAt) === +installedAt,
    ),
    eventContractImplemented: false,
    acceptingEvents: false,
  };
}

export function validateServerPixelEnvelope(
  body: unknown,
  binding: ServerPixelBinding,
  now = new Date(),
) {
  const parsed = messageSchema.safeParse(body);
  if (!parsed.success)
    throw new AppError('Push envelope is invalid', 400, 'SERVER_PIXEL_ENVELOPE_INVALID');
  const { message, subscription } = parsed.data;
  const id = message.messageId ?? message.message_id;
  const time = message.publishTime ?? message.publish_time;
  const inconsistent =
    (message.messageId && message.message_id && message.messageId !== message.message_id) ||
    (message.publishTime && message.publish_time && message.publishTime !== message.publish_time);
  if (
    subscription !== binding.subscription ||
    !id ||
    !time ||
    inconsistent ||
    +new Date(time) < +new Date(binding.installedAt) ||
    +new Date(time) > +now + 60_000 ||
    Buffer.from(message.data, 'base64').toString('base64') !== message.data
  )
    throw new AppError('Push envelope is invalid', 400, 'SERVER_PIXEL_ENVELOPE_INVALID');
  // The opaque data is intentionally not decoded as a Shopify event or stored.
  // Transport identity does not establish event provenance, order identity or consent.
}

export async function checkServerPixelInstallation(binding: ServerPixelBinding) {
  const connection = await prisma.shopifyConnection.findUnique({
    where: { storeId: binding.storeId },
    select: { status: true, installedAt: true, scopes: true },
  });
  const scopes = [
    'read_pixels',
    'read_customer_events',
    'read_server_pixels',
    'write_server_pixels',
  ];
  if (
    !connection ||
    connection.status !== 'ACTIVE' ||
    +connection.installedAt !== +new Date(binding.installedAt) ||
    scopes.some((scope) => !connection.scopes.includes(scope))
  )
    throw new AppError(
      'Server pixel access requires reconfiguration',
      503,
      'SERVER_PIXEL_INSTALLATION_UNAVAILABLE',
    );
}
