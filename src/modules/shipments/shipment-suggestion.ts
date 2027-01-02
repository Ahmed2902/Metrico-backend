import { foldRegionText, normaliseRegion } from '../regions/index.js';
import { madeBeforeOrder } from './shipment-matching.js';

/**
 * Orders that look like a parcel's own, for a parcel no exact match could link. Pure: no database.
 *
 * A suggestion is never a link. It changes no order, no revenue and no cost until a person confirms it, and it says why it was made.
 * What is compared: the cash to collect with the order total, the governorate and area, the dates, the number of items, and an order
 * number written in the parcel's note. A name, phone or street is not stored by Metrico and is not used.
 *
 * An order is offered only when its dates fit, nothing known contradicts it, and either the cash or a written order number agrees: a city
 * and a day alone fit dozens of orders. LIKELY means the cash and the governorate agree, or the order number is written on the parcel,
 * and no other order and no other waiting parcel fits as well. Everything else is POSSIBLE.
 */
export type SuggestionReason = 'ORDER_NUMBER_IN_NOTE' | 'SAME_CASH' | 'SAME_REGION' | 'SAME_AREA' | 'SAME_ITEMS' | 'CLOSE_DATE';
export type SuggestionStrength = 'LIKELY' | 'POSSIBLE';
export interface Suggestion {
  orderId: string;
  orderName: string;
  orderedAt: Date;
  strength: SuggestionStrength;
  reasons: SuggestionReason[];
}

export interface SuggestionParcel {
  id: string;
  kind: string;
  /** When the parcel was made at the courier, or first seen. */
  at: Date;
  codAmount: number | null;
  currencyCode: string | null;
  city: string | null;
  zone: string | null;
  items: number | null;
  /** Order numbers written on the parcel, without `#`. */
  mentions: readonly string[];
  /** Orders a person said are not this parcel's. */
  refusedOrderIds: ReadonlySet<string>;
}
export interface SuggestionOrder {
  id: string;
  name: string;
  placedAt: Date;
  total: number | null;
  currencyCode: string;
  /** Part of the money was paid or given back, so the cash may differ from the total. */
  partlySettled: boolean;
  regionKey: string | null;
  city: string | null;
  items: number | null;
  /** The order has a live delivery parcel already. */
  hasParcel: boolean;
}

/** A parcel is made at most this long after its order. */
export const SUGGESTION_MAX_DAYS = 14;
const MAX_SHOWN = 3;
const DAY = 86_400_000;
/** Couriers round the cash to whole pounds. */
const CASH_TOLERANCE = 1;
const DELIVERY_KINDS = new Set(['FORWARD', 'EXCHANGE']);

export const canSuggestFor = (parcel: Pick<SuggestionParcel, 'kind'>) => DELIVERY_KINDS.has(parcel.kind);
const bare = (name: string) => name.trim().replace(/^#/, '').toUpperCase();
/** Bosta delivers in Egypt only, so its city is an Egyptian one. */
const parcelRegion = (city: string | null) => (city ? normaliseRegion({ countryCode: 'EG', city }).regionKey : null);

/** Why this order fits the parcel, or null when it does not. */
export function fit(parcel: SuggestionParcel, order: SuggestionOrder): SuggestionReason[] | null {
  if (!canSuggestFor(parcel) || parcel.refusedOrderIds.has(order.id)) return null;
  if (madeBeforeOrder(parcel.at, order.placedAt) || parcel.at.getTime() - order.placedAt.getTime() > SUGGESTION_MAX_DAYS * DAY) return null;

  const written = parcel.mentions.some((mention) => bare(mention) === bare(order.name));
  if (order.hasParcel && !written) return null;

  const cashKnown = parcel.codAmount !== null && parcel.codAmount > 0 && order.total !== null && parcel.currencyCode === order.currencyCode;
  const sameCash = cashKnown && Math.abs(parcel.codAmount! - order.total!) < CASH_TOLERANCE;
  if (cashKnown && !sameCash && !order.partlySettled) return null;

  const region = parcelRegion(parcel.city);
  if (region && order.regionKey && region !== order.regionKey) return null;
  if (!written && !sameCash) return null;

  const places = [parcel.city, parcel.zone].flatMap((place) => (place ? [foldRegionText(place)] : []));
  // The governorate written as the city says nothing more than the governorate.
  const area = order.city && !normaliseRegion({ countryCode: 'EG', province: order.city }).regionKey ? foldRegionText(order.city) : null;
  return [
    ...(written ? ['ORDER_NUMBER_IN_NOTE' as const] : []),
    ...(sameCash ? ['SAME_CASH' as const] : []),
    ...(region && region === order.regionKey ? ['SAME_REGION' as const] : []),
    ...(area && places.includes(area) ? ['SAME_AREA' as const] : []),
    // One item is what most parcels have, so it says nothing.
    ...(parcel.items !== null && parcel.items > 1 && parcel.items === order.items ? ['SAME_ITEMS' as const] : []),
    'CLOSE_DATE',
  ];
}

const has = (reasons: readonly SuggestionReason[], reason: SuggestionReason) => reasons.includes(reason);

/**
 * Suggestions for each of `parcels`. `waiting` is every parcel without an order that could compete for the same orders (it may hold
 * `parcels` too). `complete` is false when there were more orders or parcels than were read: then nothing is called likely.
 */
export function suggestOrders(parcels: readonly SuggestionParcel[], orders: readonly SuggestionOrder[], waiting: readonly SuggestionParcel[], complete: boolean): Map<string, Suggestion[]> {
  const everyone = [...new Map([...waiting, ...parcels].map((p) => [p.id, p])).values()];
  const result = new Map<string, Suggestion[]>();
  for (const parcel of parcels) {
    const fits = orders.flatMap((order) => {
      const reasons = fit(parcel, order);
      return reasons ? [{ order, reasons, written: has(reasons, 'ORDER_NUMBER_IN_NOTE') }] : [];
    });
    if (fits.length === 0) continue;
    const anyWritten = fits.some((f) => f.written);
    // A written order number outranks orders that only cost the same.
    const best = anyWritten ? fits.filter((f) => f.written) : fits;
    const only = best.length === 1 ? best[0]! : null;
    const proven = only !== null && (only.written || (has(only.reasons, 'SAME_CASH') && has(only.reasons, 'SAME_REGION')));
    const contested =
      only !== null &&
      everyone.some((other) => {
        if (other.id === parcel.id) return false;
        const reasons = fit(other, only.order);
        return reasons !== null && (!only.written || has(reasons, 'ORDER_NUMBER_IN_NOTE'));
      });
    const likely = complete && proven && !contested && !only.order.hasParcel ? only.order.id : null;

    result.set(
      parcel.id,
      best
        .sort((a, b) => b.reasons.length - a.reasons.length || Math.abs(parcel.at.getTime() - a.order.placedAt.getTime()) - Math.abs(parcel.at.getTime() - b.order.placedAt.getTime()) || a.order.id.localeCompare(b.order.id))
        .slice(0, MAX_SHOWN)
        .map(({ order, reasons }) => ({ orderId: order.id, orderName: order.name, orderedAt: order.placedAt, strength: order.id === likely ? ('LIKELY' as const) : ('POSSIBLE' as const), reasons })),
    );
  }
  return result;
}

/** Order numbers a parcel's own reference may hold when it is not exactly an order's name: `1042-A`, `Order EG-1042`. A prefix stays part of the number. Another shop's (`shop:#1042`) never counts. */
export function mentionsInReference(reference: string | null): string[] {
  if (!reference || reference.includes(':')) return [];
  return [...new Set([...reference.toUpperCase().replace(/ORDER[-_]?/g, ' ').matchAll(/(?<![A-Z\d-])(?:[A-Z]{1,8}-?)?\d{3,7}(?!\d)/g)].map((m) => m[0]))].slice(0, 3);
}
