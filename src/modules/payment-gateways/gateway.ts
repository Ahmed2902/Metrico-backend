import { createHmac, timingSafeEqual } from 'node:crypto';

import type { GatewayFee } from './gateway-fee.js';

export const GATEWAY_PROVIDERS = ['PAYMOB', 'KASHIER'] as const;
export type GatewayProvider = (typeof GATEWAY_PROVIDERS)[number];

/** What the gateway says happened to the money, not what happened to the order. */
export type GatewayStatus = 'PAID' | 'PENDING' | 'FAILED' | 'REFUNDED' | 'VOIDED';

export interface ParsedGatewayTransaction {
  providerTransactionId: string;
  /** The merchant's own order reference as the gateway echoes it. Null when the gateway sent none. */
  merchantOrderRef: string | null;
  status: GatewayStatus;
  /** The gateway's event or operation name, kept for audit. */
  kind: string;
  /** Major units. Null when the gateway did not send an amount. */
  amount: number | null;
  currencyCode: string | null;
  /** What the gateway took, its VAT and its payout. Null means the gateway did not say: Unknown, never 0. */
  fee: GatewayFee | null;
  occurredAt: Date;
}

export type GatewayVerification =
  | { ok: true; transaction: ParsedGatewayTransaction }
  | { ok: false; reason: 'BAD_SIGNATURE' | 'BAD_PAYLOAD' };

export interface GatewayWebhookInput {
  body: unknown;
  query: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
  /** The secret the merchant saved: Paymob's HMAC secret, Kashier's Payment API Key. */
  secret: string;
}

export interface PaymentGatewayProvider {
  readonly provider: GatewayProvider;
  /** Verifies the signature first and parses only a body that passed it. */
  verifyWebhook(input: GatewayWebhookInput): GatewayVerification;
}

export function hmacHex(algorithm: 'sha256' | 'sha512', secret: string, payload: string): string {
  return createHmac(algorithm, secret).update(payload).digest('hex');
}

/** Case-insensitive hex comparison in constant time. */
export function sameDigest(supplied: string | undefined, expected: string): boolean {
  if (!supplied) return false;
  const a = Buffer.from(supplied.trim().toLowerCase());
  const b = Buffer.from(expected.toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

export function finiteNumber(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function currencyOf(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : null;
}
