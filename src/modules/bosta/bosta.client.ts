import { z } from 'zod';

import { env } from '../../config/env.js';
import type { BostaAuth } from './bosta.auth.js';

/**
 * Read-only Bosta client. Every call is a GET, which is all a Read Only key may do.
 *
 * Evidence for each call (see docs/BOSTA_CONNECTION.md):
 *  - Authorization header and "Read Only keys call GET endpoints only": official docs.
 *  - GET /pickups and GET /deliveries/business/{id}: named as Read Only examples in the docs ("Returns a list
 *    of pickup requests", "Business view delivery"); the routes exist on Bosta's staging host (an
 *    unauthenticated request answers 401, not 404). Their response bodies are NOT documented in a form we could
 *    read, so parsing is tolerant and every field is optional.
 *  - There is no GET list-shipments route on v2 (staging answers 404 "Cannot GET /deliveries").
 * None of this has run against a real account (AHM-204).
 */
export type BostaApiErrorKind =
  | 'INVALID_KEY'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'UNEXPECTED';

/** Carries a kind and a fixed message only. Never the key, the URL or Bosta's response body. */
export class BostaApiError extends Error {
  constructor(
    public readonly kind: BostaApiErrorKind,
    public readonly status?: number,
  ) {
    super(`Bosta request failed: ${kind}`);
    this.name = 'BostaApiError';
  }
}

const TIMEOUT_MS = 15_000;
const TYPE_BY_CODE: Record<number, string> = { 10: 'SEND', 15: 'CASH_COLLECTION', 25: 'CUSTOMER_RETURN_PICKUP', 30: 'EXCHANGE' };

const codeOrValue = z.union([
  z.number(),
  z.string(),
  z.looseObject({ code: z.union([z.number(), z.string()]).optional(), value: z.string().optional() }),
]);

const deliverySchema = z.looseObject({
  _id: z.union([z.string(), z.number()]).optional(),
  trackingNumber: z.union([z.string(), z.number()]).optional(),
  state: codeOrValue.optional(),
  type: codeOrValue.optional(),
  cod: z.union([z.number(), z.string()]).nullish(),
  businessReference: z.string().nullish(),
  updatedAt: z.string().nullish(),
});

export type BostaDelivery = {
  id?: string;
  trackingNumber?: string;
  /** Bosta's numeric state code, when the response carries one we can read. */
  state?: number;
  /** One of the webhook type strings (SEND, EXCHANGE, ...), when it can be read. */
  type?: string;
  cod?: number;
  businessReference?: string;
  updatedAt?: Date;
};

function stateCode(value: z.infer<typeof codeOrValue> | undefined): number | undefined {
  const raw = typeof value === 'object' && value !== null ? value.code : value;
  const n = typeof raw === 'string' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined;
}

function typeName(value: z.infer<typeof codeOrValue> | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return /^\d+$/.test(value) ? TYPE_BY_CODE[Number(value)] : value.toUpperCase();
  if (typeof value === 'number') return TYPE_BY_CODE[value];
  if (typeof value.value === 'string' && value.value && !/^\d+$/.test(value.value)) return value.value.toUpperCase();
  const code = typeof value.code === 'string' ? Number(value.code) : value.code;
  return typeof code === 'number' ? TYPE_BY_CODE[code] : undefined;
}

export class BostaClient {
  constructor(
    private readonly baseUrl: string = env.BOSTA_API_BASE_URL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!baseUrl.startsWith('https://')) throw new Error('The Bosta API base URL must use https');
  }

  private async get(path: string, auth: BostaAuth): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, '')}${path}`, {
        method: 'GET',
        headers: { ...auth.headers(), Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new BostaApiError('UNAVAILABLE');
    }
    if (response.status === 401) throw new BostaApiError('INVALID_KEY', 401);
    if (response.status === 403) throw new BostaApiError('FORBIDDEN', 403);
    if (response.status === 404) throw new BostaApiError('NOT_FOUND', 404);
    if (response.status === 429) throw new BostaApiError('RATE_LIMITED', 429);
    if (response.status >= 500) throw new BostaApiError('UNAVAILABLE', response.status);
    if (!response.ok) throw new BostaApiError('UNEXPECTED', response.status);
    try {
      return await response.json();
    } catch {
      throw new BostaApiError('UNEXPECTED', response.status);
    }
  }

  /** A successful GET of a Read Only endpoint proves the key is valid; the body is not interpreted. */
  async validateKey(auth: BostaAuth): Promise<void> {
    await this.get('/pickups', auth);
  }

  /** Current state of one shipment Metrico already knows about. */
  async getDelivery(auth: BostaAuth, deliveryId: string): Promise<BostaDelivery> {
    const body = (await this.get(`/deliveries/business/${encodeURIComponent(deliveryId)}`, auth)) as Record<string, unknown> | null;
    const record = body && typeof body === 'object' && 'data' in body && body.data && typeof body.data === 'object' ? body.data : body;
    const parsed = deliverySchema.safeParse(record);
    if (!parsed.success) throw new BostaApiError('UNEXPECTED');
    const d = parsed.data;
    const cod = d.cod === null || d.cod === undefined || d.cod === '' ? undefined : Number(d.cod);
    const updatedAt = d.updatedAt ? new Date(d.updatedAt) : undefined;
    return {
      id: d._id === undefined ? undefined : String(d._id),
      trackingNumber: d.trackingNumber === undefined ? undefined : String(d.trackingNumber),
      state: stateCode(d.state),
      type: typeName(d.type),
      cod: cod !== undefined && Number.isFinite(cod) ? cod : undefined,
      businessReference: d.businessReference?.trim() || undefined,
      updatedAt: updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : undefined,
    };
  }
}

export const bostaClient = new BostaClient();
