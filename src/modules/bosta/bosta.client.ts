import { z } from 'zod';

import { env } from '../../config/env.js';
import type { BostaAuth } from './bosta.auth.js';

/**
 * Read-only Bosta client. Every call is a GET, which is all a Read Only key may do.
 *
 * Evidence for each call (see docs/BOSTA_CONNECTION.md):
 *  - Authorization header and "Read Only keys call GET endpoints only": official docs.
 *  - GET /deliveries/business/{trackingNumber}: documented with an example answer (docs.bosta.co, api.yaml).
 *  - GET /pickup-locations (no parameters) and GET /pickups (`page` is required): documented in api.yaml and
 *    named as Read Only examples. Used only to check a key. Bosta looks at the key before the parameters: every
 *    wrong key gets 401 with error code 1028 on the live host.
 *  - There is no GET list-shipments route on v2 (staging answers 404 "Cannot GET /deliveries").
 *  - `searchDeliveries` is the one POST. It is the only way to list past shipments, it is third-party evidence
 *    only, but it answered with parcels on a real account (2027-01-02). It reads, never changes anything at Bosta,
 *    and a refusal is reported as `FORBIDDEN`/`NOT_FOUND` so the import can say "not available" honestly.
 * Seen on one real account (2027-01-02, two delivered parcels): the search, the delivery read and the fee. That
 * search also returned parcels created years before the asked window, so the date filter cannot be relied on.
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
/** Documented with a 401: "User is not authorized!". The key is known but may not do this. A wrong key is 1028. */
const NOT_AUTHORIZED_CODE = 1007;
/** Cheap documented reads, each of which proves a key. The second is asked only when the first cannot tell. */
const KEY_CHECKS = ['/pickup-locations', '/pickups?page=1&limit=1'];
const TYPE_BY_CODE: Record<number, string> = { 10: 'SEND', 15: 'CASH_COLLECTION', 25: 'CUSTOMER_RETURN_PICKUP', 30: 'EXCHANGE' };

const codeOrValue = z.union([
  z.number(),
  z.string(),
  z.looseObject({ code: z.union([z.number(), z.string()]).optional(), value: z.string().optional() }),
]);

// Bosta's documented address has `city`, `zoneName` and `districtName`; older responses nest them as objects. Only place names are read:
// the street, the building and the receiver are never parsed (AHM-311).
const placeName = z.union([z.string(), z.looseObject({ name: z.string().nullish() })]).nullish().catch(undefined);
const addressSchema = z.looseObject({ city: placeName, zone: placeName, zoneName: placeName, district: placeName, districtName: placeName }).nullish().catch(undefined);

const deliverySchema = z.looseObject({
  dropOffAddress: addressSchema,
  _id: z.union([z.string(), z.number()]).optional(),
  trackingNumber: z.union([z.string(), z.number()]).optional(),
  state: codeOrValue.optional(),
  type: codeOrValue.optional(),
  cod: z.union([z.number(), z.string()]).nullish(),
  businessReference: z.string().nullish(),
  uniqueBusinessReference: z.string().nullish().catch(undefined),
  updatedAt: z.string().nullish(),
  createdAt: z.string().nullish(),
  shipmentFees: z.unknown().optional(),
  deliveryAttemptsLength: z.unknown().optional(),
  // Documented for a new parcel: `specs.packageDetails.{itemsCount, description}` and `notes`. Free text, so only order numbers are taken from it.
  specs: z.looseObject({ packageDetails: z.looseObject({ itemsCount: z.unknown().optional(), description: z.unknown().optional() }).nullish().catch(undefined) }).nullish().catch(undefined),
  notes: z.unknown().optional(),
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
  createdAt?: Date;
  /** What Bosta charges for the parcel. Bosta does not say whether VAT is inside, nor the currency. */
  fee?: number;
  attempts?: number;
  /** Items in the parcel, as typed by the merchant. */
  items?: number;
  /** Order numbers written in the description or the note. The text itself is dropped here. */
  orderMentions?: string[];
  /** Where the parcel goes, as names only: the city, and the district (or zone) inside it. */
  city?: string;
  district?: string;
};

/** One page of the (Unconfirmed) search. `bytes` is the response size, for the usage budget. */
export type BostaDeliveryPage = { deliveries: BostaDelivery[]; returned: number; bytes: number };

export type BostaSearchRequest = { page: number; limit: number; from: Date; to: Date };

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
    return (await this.send('GET', path, auth)).body;
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    auth: BostaAuth,
    jsonBody?: Record<string, unknown>,
  ): Promise<{ body: unknown; bytes: number }> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          ...auth.headers(),
          Accept: 'application/json',
          ...(jsonBody ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(jsonBody ? { body: JSON.stringify(jsonBody) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new BostaApiError('UNAVAILABLE');
    }
    if (response.status === 401) throw new BostaApiError((await errorCode(response)) === NOT_AUTHORIZED_CODE ? 'FORBIDDEN' : 'INVALID_KEY', 401);
    if (response.status === 403) throw new BostaApiError('FORBIDDEN', 403);
    if (response.status === 404) throw new BostaApiError('NOT_FOUND', 404);
    if (response.status === 429) throw new BostaApiError('RATE_LIMITED', 429);
    if (response.status >= 500) throw new BostaApiError('UNAVAILABLE', response.status);
    if (!response.ok) throw new BostaApiError('UNEXPECTED', response.status);
    try {
      const text = await response.text();
      return { body: JSON.parse(text), bytes: new TextEncoder().encode(text).byteLength };
    } catch {
      throw new BostaApiError('UNEXPECTED', response.status);
    }
  }

  /** A successful GET of a Read Only endpoint proves the key is valid; the body is not interpreted. */
  async validateKey(auth: BostaAuth): Promise<void> {
    for (const [index, path] of KEY_CHECKS.entries()) {
      try {
        await this.get(path, auth);
        return;
      } catch (error) {
        const unclear = error instanceof BostaApiError && ['FORBIDDEN', 'NOT_FOUND', 'UNEXPECTED'].includes(error.kind);
        if (!unclear || index === KEY_CHECKS.length - 1) throw error;
      }
    }
  }

  /** Current state and fee of one shipment Metrico already knows about. The documented parameter is the tracking number. */
  async getDelivery(auth: BostaAuth, trackingNumber: string): Promise<BostaDelivery> {
    const body = (await this.get(`/deliveries/business/${encodeURIComponent(trackingNumber)}`, auth)) as Record<string, unknown> | null;
    const record = body && typeof body === 'object' && 'data' in body && body.data && typeof body.data === 'object' ? body.data : body;
    const parsed = parseDelivery(record);
    if (!parsed) throw new BostaApiError('UNEXPECTED');
    return parsed;
  }

  /**
   * One page of past shipments created or updated in a window (Unconfirmed route and body, see the header).
   * Items that cannot be read are dropped, not guessed; an answer that is not a list at all is `UNEXPECTED`.
   */
  async searchDeliveries(auth: BostaAuth, request: BostaSearchRequest): Promise<BostaDeliveryPage> {
    const { body, bytes } = await this.send('POST', '/deliveries/search', auth, {
      pageId: request.page,
      pageLimit: request.limit,
      creationDateFrom: request.from.toISOString(),
      creationDateTo: request.to.toISOString(),
    });
    const list = extractList(body);
    if (!list) throw new BostaApiError('UNEXPECTED');
    return {
      deliveries: list.flatMap((item) => {
        const delivery = parseDelivery(item);
        return delivery?.id ? [delivery] : [];
      }),
      // Count what Bosta returned, not what we could read: a short page is how the end is detected.
      returned: list.length,
      bytes,
    };
  }
}

/** Bosta's own number for a refusal; the message next to it is never read. */
async function errorCode(response: Response): Promise<number | undefined> {
  const body = (await response.json().catch(() => null)) as { errorCode?: unknown } | null;
  const code = Number(body?.errorCode ?? NaN);
  return Number.isInteger(code) ? code : undefined;
}

function extractList(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const data = record.data;
  if (Array.isArray(data)) return data;
  for (const holder of [data, record]) {
    if (holder && typeof holder === 'object') {
      const { deliveries, list } = holder as Record<string, unknown>;
      if (Array.isArray(deliveries)) return deliveries;
      // The name every documented Bosta list uses.
      if (Array.isArray(list)) return list;
    }
  }
  return null;
}

function place(value: z.infer<typeof placeName>): string | undefined {
  return (typeof value === 'string' ? value : value?.name)?.trim().slice(0, 100) || undefined;
}

function feeOf(value: unknown): number | undefined {
  const fee = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof fee === 'number' && Number.isFinite(fee) && fee >= 0 && fee < 1_000_000 ? fee : undefined;
}

/** `#1042`, `order 1042`, `order no. EG-1042`, `طلب رقم 1042`. Never a longer number: that is a phone. */
const ORDER_MENTION = /(?:#|\border(?:\s*(?:no\.?|number|id))?|(?:طلب|أوردر|اوردر)(?:\s*رقم)?)\s*[:#]?\s*([a-z]{0,6}-?\d{3,7})(?![\d\p{L}])/giu;

export function orderMentionsIn(...texts: unknown[]): string[] {
  const found = texts.flatMap((text) => (typeof text === 'string' ? [...text.slice(0, 2000).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).matchAll(ORDER_MENTION)].map((m) => m[1]!.toUpperCase()) : []));
  return [...new Set(found)].slice(0, 5);
}

function parseDelivery(record: unknown): BostaDelivery | null {
  const parsed = deliverySchema.safeParse(record);
  if (!parsed.success) return null;
  const d = parsed.data;
  const cod = d.cod === null || d.cod === undefined || d.cod === '' ? undefined : Number(d.cod);
  const count = Number(d.deliveryAttemptsLength ?? NaN);
  const details = d.specs?.packageDetails;
  const items = Number(details?.itemsCount ?? NaN);
  const mentions = orderMentionsIn(details?.description, d.notes);
  const date = (value: string | null | undefined) => {
    const at = value ? new Date(value) : undefined;
    return at && !Number.isNaN(at.getTime()) ? at : undefined;
  };
  return {
    id: d._id === undefined ? undefined : String(d._id),
    trackingNumber: d.trackingNumber === undefined ? undefined : String(d.trackingNumber),
    state: stateCode(d.state),
    type: typeName(d.type),
    cod: cod !== undefined && Number.isFinite(cod) ? cod : undefined,
    // The second field is documented as "a unique identifier for your order"; used only when the first is empty.
    businessReference: d.businessReference?.trim() || d.uniqueBusinessReference?.trim() || undefined,
    updatedAt: date(d.updatedAt),
    createdAt: date(d.createdAt),
    fee: feeOf(d.shipmentFees),
    attempts: Number.isInteger(count) && count >= 0 && count < 1000 ? count : undefined,
    ...(Number.isInteger(items) && items > 0 && items < 10_000 ? { items } : {}),
    ...(mentions.length > 0 ? { orderMentions: mentions } : {}),
    city: place(d.dropOffAddress?.city),
    district: place(d.dropOffAddress?.districtName) ?? place(d.dropOffAddress?.district) ?? place(d.dropOffAddress?.zoneName) ?? place(d.dropOffAddress?.zone),
  };
}

export const bostaClient = new BostaClient();
