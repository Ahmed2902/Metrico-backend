import type { ShipmentKind, ShipmentStatus } from '../../generated/prisma/client.js';

/**
 * Bosta's own shipment types as they appear in the webhook `type` field. Docs-only (AHM-205).
 * A type Metrico does not recognise stays `UNKNOWN`; it is never guessed from the state code.
 */
const KIND_BY_TYPE: Record<string, ShipmentKind> = {
  SEND: 'FORWARD',
  FXF_SEND: 'FORWARD',
  EXCHANGE: 'EXCHANGE',
  CUSTOMER_RETURN_PICKUP: 'CUSTOMER_RETURN',
  RTO: 'RETURN_TO_SENDER',
};

export function bostaKind(rawType: string | null | undefined): ShipmentKind {
  return (rawType ? KIND_BY_TYPE[rawType.toUpperCase()] : undefined) ?? 'UNKNOWN';
}

type Rule = {
  /** Kinds the state applies to; omitted means every recognised kind. */
  kinds?: ShipmentKind[];
  /** `null` means Bosta's archive marker: keep the status the shipment already has. */
  status: ShipmentStatus | null;
};

const FORWARD: ShipmentKind[] = ['FORWARD'];
const RETURNING: ShipmentKind[] = ['EXCHANGE', 'CUSTOMER_RETURN', 'RETURN_TO_SENDER'];

/**
 * Bosta's published state table ("Bosta States", get-delivery-status-via-webhook). The same code can mean
 * different things for different shipment types, so one code can have several rules. The mapping is
 * the proposal in docs/COURIER_DATA_CONTRACT.md; AHM-209 owns the final lifecycle. A (type, state) pair
 * with no rule maps to UNKNOWN.
 */
const RULES: Record<number, Rule[]> = {
  10: [{ status: 'CREATED' }],
  20: [{ status: 'CREATED' }],
  21: [{ kinds: ['FORWARD', 'EXCHANGE'], status: 'IN_TRANSIT' }],
  22: [{ kinds: ['CUSTOMER_RETURN', 'EXCHANGE'], status: 'IN_TRANSIT' }],
  23: [{ kinds: ['CUSTOMER_RETURN', 'EXCHANGE'], status: 'RETURN_IN_PROGRESS' }],
  24: [{ status: 'IN_TRANSIT' }],
  30: [{ status: 'IN_TRANSIT' }],
  41: [
    { kinds: FORWARD, status: 'OUT_FOR_DELIVERY' },
    { kinds: RETURNING, status: 'RETURN_IN_PROGRESS' },
  ],
  45: [{ kinds: FORWARD, status: 'DELIVERED' }],
  46: [{ kinds: RETURNING, status: 'RETURNED' }],
  47: [{ status: 'EXCEPTION' }],
  48: [{ status: 'CANCELLED' }],
  49: [{ status: 'CANCELLED' }],
  100: [{ status: 'EXCEPTION' }],
  101: [{ status: 'EXCEPTION' }],
  102: [{ status: 'EXCEPTION' }],
  103: [{ kinds: RETURNING, status: 'RETURN_IN_PROGRESS' }],
  104: [{ status: null }],
  105: [{ status: 'EXCEPTION' }],
};

export type BostaStatusResult = {
  kind: ShipmentKind;
  /** `null`: Bosta archived the shipment, so the shipment keeps its current status. */
  status: ShipmentStatus | null;
  /** True when a documented rule matched; false means the pair was not recognised. */
  mapped: boolean;
};

export function mapBostaState(rawType: string | null | undefined, state: number): BostaStatusResult {
  const kind = bostaKind(rawType);
  const rule = RULES[state]?.find((r) => !r.kinds || r.kinds.includes(kind));
  // An unrecognised type never gets a delivered or returned outcome, even if the code looks familiar.
  if (!rule || kind === 'UNKNOWN') return { kind, status: 'UNKNOWN', mapped: false };
  return { kind, status: rule.status, mapped: true };
}
