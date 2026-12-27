import {
  asRecord,
  currencyOf,
  finiteNumber,
  hmacHex,
  sameDigest,
  type GatewayStatus,
  type GatewayVerification,
  type GatewayWebhookInput,
  type PaymentGatewayProvider,
} from './gateway.js';

/**
 * Paymob "transaction processed callback". Built from Paymob's documentation and not yet run against a live
 * Paymob account. The HMAC is SHA-512 over the values of these fields, in this order, concatenated with no
 * separator, keyed with the merchant's HMAC secret from the Paymob dashboard. The result arrives as the
 * `hmac` query parameter. Booleans are the strings "true" and "false".
 */
export const PAYMOB_HMAC_FIELDS = [
  'amount_cents',
  'created_at',
  'currency',
  'error_occured',
  'has_parent_transaction',
  'id',
  'integration_id',
  'is_3d_secure',
  'is_auth',
  'is_capture',
  'is_refunded',
  'is_standalone_payment',
  'is_voided',
  'order.id',
  'owner',
  'pending',
  'source_data.pan',
  'source_data.sub_type',
  'source_data.type',
  'success',
] as const;

function lookup(obj: Record<string, unknown>, path: string): unknown {
  let current: unknown = obj;
  for (const part of path.split('.')) {
    const record = asRecord(current);
    if (!record) return undefined;
    current = record[part];
  }
  return current;
}

export function paymobSignaturePayload(obj: Record<string, unknown>): string {
  return PAYMOB_HMAC_FIELDS.map((path) => {
    const value = lookup(obj, path);
    return value === undefined || value === null ? '' : String(value);
  }).join('');
}

function statusOf(obj: Record<string, unknown>): GatewayStatus {
  if (obj.is_voided === true) return 'VOIDED';
  if (obj.is_refunded === true) return 'REFUNDED';
  if (obj.pending === true) return 'PENDING';
  return obj.success === true ? 'PAID' : 'FAILED';
}

export const paymob: PaymentGatewayProvider = {
  provider: 'PAYMOB',
  verifyWebhook({ body, query, secret }: GatewayWebhookInput): GatewayVerification {
    const envelope = asRecord(body);
    const obj = asRecord(envelope?.obj);
    if (!obj) return { ok: false, reason: 'BAD_PAYLOAD' };
    const supplied = typeof query.hmac === 'string' ? query.hmac : undefined;
    if (!sameDigest(supplied, hmacHex('sha512', secret, paymobSignaturePayload(obj)))) {
      return { ok: false, reason: 'BAD_SIGNATURE' };
    }
    const id = obj.id;
    const created = typeof obj.created_at === 'string' ? new Date(obj.created_at) : null;
    if ((typeof id !== 'number' && typeof id !== 'string') || !created || Number.isNaN(created.getTime())) {
      return { ok: false, reason: 'BAD_PAYLOAD' };
    }
    const cents = finiteNumber(obj.amount_cents);
    const order = asRecord(obj.order);
    const ref = order?.merchant_order_id;
    return {
      ok: true,
      transaction: {
        providerTransactionId: String(id),
        merchantOrderRef: typeof ref === 'string' || typeof ref === 'number' ? String(ref) : null,
        status: statusOf(obj),
        kind: 'TRANSACTION',
        amount: cents === null ? null : cents / 100,
        currencyCode: currencyOf(obj.currency),
        // Paymob's callback carries no fee. It is read later with the merchant's API key, or stays Unknown.
        fee: null,
        occurredAt: created,
      },
    };
  },
};
