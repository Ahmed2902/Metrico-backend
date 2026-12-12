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
 * Kashier webhook. Built from Kashier's documentation and not yet run against a live Kashier account.
 * `data.signatureKeys` names the fields that were signed. They are sorted alphabetically, each value is
 * URL-encoded, the pairs are joined as `key=value` with `&`, and the string is HMAC-SHA256'd with the
 * merchant's Payment API Key. The result is the `x-kashier-signature` header. A `hash` field in the
 * payload is ignored.
 */
function encodeValue(value: unknown): string {
  // Same as the query-string library's strict mode: encodeURIComponent plus !'()*.
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function kashierSignaturePayload(data: Record<string, unknown>): string | null {
  const keys = data.signatureKeys;
  if (!Array.isArray(keys) || keys.length === 0 || !keys.every((k) => typeof k === 'string')) return null;
  return [...(keys as string[])]
    .sort()
    .filter((key) => data[key] !== undefined && data[key] !== null)
    .map((key) => `${key}=${encodeValue(data[key])}`)
    .join('&');
}

/**
 * What Kashier took from this payment. The documentation lists `totalSellingFees`, `vat` and `settledAmount` in
 * `settlementInfo` but does not say whether `totalSellingFees` already includes VAT. So a fee is reported only when
 * the block agrees with itself: amount minus settledAmount must equal the fees plus VAT (or the fees alone when no VAT
 * is sent), to the cent. Anything else is null (Unknown), never a guess and never 0.
 */
export function kashierFee(amount: number | null, info: Record<string, unknown> | null): number | null {
  if (amount === null || !info) return null;
  const fees = finiteNumber(info.totalSellingFees);
  const settled = finiteNumber(info.settledAmount);
  if (fees === null || settled === null) return null;
  const vat = finiteNumber(info.vat);
  const taken = Math.round((amount - settled) * 100);
  const withVat = Math.round((fees + (vat ?? 0)) * 100);
  const feesOnly = Math.round(fees * 100);
  if (vat !== null && taken === withVat) return withVat / 100;
  if (taken === feesOnly) return feesOnly / 100;
  return null;
}

function statusOf(event: string, raw: unknown): GatewayStatus | null {
  const status = typeof raw === 'string' ? raw.toUpperCase() : '';
  if (status === 'FAILURE') return 'FAILED';
  if (status === 'PENDING') return 'PENDING';
  if (status !== 'SUCCESS') return null;
  if (event === 'refund' || event === 'partial_refund') return 'REFUNDED';
  if (event === 'void' || event === 'reversal') return 'VOIDED';
  // `authorize` holds funds without collecting them: not paid until a `capture` succeeds.
  if (event === 'authorize') return 'PENDING';
  return 'PAID';
}

export const kashier: PaymentGatewayProvider = {
  provider: 'KASHIER',
  verifyWebhook({ body, headers, secret }: GatewayWebhookInput): GatewayVerification {
    const envelope = asRecord(body);
    const data = asRecord(envelope?.data);
    const event = typeof envelope?.event === 'string' ? envelope.event : null;
    if (!data || !event) return { ok: false, reason: 'BAD_PAYLOAD' };
    const payload = kashierSignaturePayload(data);
    if (payload === null) return { ok: false, reason: 'BAD_SIGNATURE' };
    const header = headers['x-kashier-signature'];
    if (!sameDigest(Array.isArray(header) ? header[0] : header, hmacHex('sha256', secret, payload))) {
      return { ok: false, reason: 'BAD_SIGNATURE' };
    }
    const status = statusOf(event, data.status);
    const id = data.transactionId;
    const when = [data.creationDate, asRecord(data.metaData)?.time].find((v) => typeof v === 'string');
    const occurredAt = typeof when === 'string' ? new Date(when) : null;
    if (!status || typeof id !== 'string' || !occurredAt || Number.isNaN(occurredAt.getTime())) {
      return { ok: false, reason: 'BAD_PAYLOAD' };
    }
    const ref = data.merchantOrderId;
    return {
      ok: true,
      transaction: {
        providerTransactionId: id,
        merchantOrderRef: typeof ref === 'string' || typeof ref === 'number' ? String(ref) : null,
        status,
        kind: event,
        amount: finiteNumber(data.amount),
        currencyCode: currencyOf(data.currency),
        // Only the settlement block carries fees, and not every transaction has one.
        feeAmount: kashierFee(finiteNumber(data.amount), asRecord(data.settlementInfo)),
        occurredAt,
      },
    };
  },
};
