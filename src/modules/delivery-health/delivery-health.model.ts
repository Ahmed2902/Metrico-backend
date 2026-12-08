/**
 * Event delivery health (AHM-235, 06b.1). Pure.
 *
 * The question: did the purchase (and funnel) signal reach each ad platform? Shopify orders are the truth for purchases;
 * a delivery row is Metrico's record of sending that purchase to a platform. Everything here is counts of those records.
 *
 * What is NOT here, on purpose:
 *  - Platform match quality (Meta EMQ and the like). Metrico does not read it, so the match section is the factual share
 *    of delivered events that carried each kind of identifier. The identifiers themselves are never returned.
 *  - Deduplication counts. Metrico stops duplicates before sending (one delivery per destination and event key) and no
 *    platform reports a count back, so `deduplicated` is Unknown, never 0.
 */

export const DELIVERY_PROVIDERS = ['META', 'TIKTOK', 'GOOGLE_ADS'] as const;
export type DeliveryProvider = (typeof DELIVERY_PROVIDERS)[number];
/** A delivered event counts as late when it reached the platform this long after the event happened. */
export const LATE_AFTER_HOURS = 24;
export const PURCHASE_EVENT = 'PURCHASE';

/** What each platform can be asked for. Where a platform does not report something, it is Unknown, not zero. */
export const EVENT_DELIVERY_CAPABILITIES: Record<DeliveryProvider, { purchaseEvents: boolean; funnelEvents: readonly string[]; platformMatchQuality: boolean; platformDeduplicationCount: boolean }> = {
  META: { purchaseEvents: true, funnelEvents: ['PAGE_VIEW', 'PRODUCT_VIEW', 'ADD_TO_CART', 'BEGIN_CHECKOUT'], platformMatchQuality: false, platformDeduplicationCount: false },
  TIKTOK: { purchaseEvents: true, funnelEvents: ['PRODUCT_VIEW', 'ADD_TO_CART', 'BEGIN_CHECKOUT'], platformMatchQuality: false, platformDeduplicationCount: false },
  GOOGLE_ADS: { purchaseEvents: true, funnelEvents: [], platformMatchQuality: false, platformDeduplicationCount: false },
};

export const IDENTIFIER_KINDS = ['clickId', 'browserId', 'email', 'phone', 'externalId', 'userAgent', 'ip'] as const;
export type IdentifierKind = (typeof IDENTIFIER_KINDS)[number];

/** One grouped row of delivery records, as the repository reads them. */
export interface DeliveryRow {
  day: string;
  provider: DeliveryProvider;
  eventName: string;
  status: 'PENDING' | 'PROCESSING' | 'RETRY' | 'DELIVERED' | 'DEAD' | 'SKIPPED';
  reasonCode: string | null;
  count: number;
  /** Delivered rows that reached the platform later than LATE_AFTER_HOURS after the event. */
  late: number;
  /** Rows still waiting although the event is older than LATE_AFTER_HOURS. */
  overdue: number;
  /** Delivered rows whose identifier coverage was measured, and how many carried each kind. */
  measured: number;
  identifiers: Record<IdentifierKind, number>;
}

export interface OrderGapRow {
  provider: DeliveryProvider;
  orders: number;
  accepted: number;
  waiting: number;
  failed: number;
  excluded: number;
  notQueued: number;
}

export interface OrderGapDailyRow {
  day: string;
  provider: DeliveryProvider;
  orders: number;
  accepted: number;
  waiting: number;
  failed: number;
}

export interface DestinationRow {
  provider: DeliveryProvider;
  active: number;
  /** LIVE sends. SHADOW records without sending. PAUSED holds. Null when no active destination exists. */
  mode: 'LIVE' | 'SHADOW' | 'PAUSED' | null;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const rate = (part: number, whole: number) => (whole > 0 ? round(part / whole) : null);
const IN_FLIGHT = new Set(['PENDING', 'PROCESSING', 'RETRY']);

export interface DeliveryCell {
  accepted: number;
  failed: number;
  failedByReason: Record<string, number>;
  inFlight: number;
  skipped: number;
  skippedByReason: Record<string, number>;
  late: number;
  overdue: number;
  /** Accepted plus failed: the events that reached a final outcome. */
  finished: number;
  acceptanceRate: number | null;
  failureRate: number | null;
  deduplicated: { state: 'UNKNOWN'; count: null; reason: string };
}

const DEDUP_REASON = 'Metrico sends each event once per destination and no platform reports a duplicate count back.';

function emptyCell(): DeliveryCell {
  return { accepted: 0, failed: 0, failedByReason: {}, inFlight: 0, skipped: 0, skippedByReason: {}, late: 0, overdue: 0, finished: 0, acceptanceRate: null, failureRate: null, deduplicated: { state: 'UNKNOWN', count: null, reason: DEDUP_REASON } };
}

function addRow(cell: DeliveryCell, row: DeliveryRow) {
  if (row.status === 'DELIVERED') {
    cell.accepted += row.count;
    cell.late += row.late;
  } else if (row.status === 'DEAD') {
    cell.failed += row.count;
    const reason = row.reasonCode ?? 'UNSPECIFIED';
    cell.failedByReason[reason] = (cell.failedByReason[reason] ?? 0) + row.count;
  } else if (row.status === 'SKIPPED') {
    cell.skipped += row.count;
    const reason = row.reasonCode ?? 'UNSPECIFIED';
    cell.skippedByReason[reason] = (cell.skippedByReason[reason] ?? 0) + row.count;
  } else if (IN_FLIGHT.has(row.status)) {
    cell.inFlight += row.count;
    cell.overdue += row.overdue;
  }
}

function finish(cell: DeliveryCell): DeliveryCell {
  cell.finished = cell.accepted + cell.failed;
  cell.acceptanceRate = rate(cell.accepted, cell.finished);
  cell.failureRate = rate(cell.failed, cell.finished);
  return cell;
}

export interface MatchSummary {
  label: string;
  note: string;
  state: 'KNOWN' | 'UNKNOWN';
  measured: number;
  /** Share of measured delivered events that carried each kind of identifier. The identifiers are never returned. */
  coverage: Record<IdentifierKind, number | null>;
}

function matchOf(rows: DeliveryRow[]): MatchSummary {
  const delivered = rows.filter((r) => r.status === 'DELIVERED');
  const measured = delivered.reduce((s, r) => s + r.measured, 0);
  const coverage = Object.fromEntries(IDENTIFIER_KINDS.map((kind) => [kind, rate(delivered.reduce((s, r) => s + r.identifiers[kind], 0), measured)])) as Record<IdentifierKind, number | null>;
  return {
    label: 'Identifiers sent with delivered events',
    note: 'The share of delivered events that carried each kind of identifier. This is what Metrico sent, not the platform’s own match quality, which Metrico does not read.',
    state: measured > 0 ? 'KNOWN' : 'UNKNOWN',
    measured,
    coverage,
  };
}

export interface PurchaseGap {
  state: 'KNOWN' | 'UNKNOWN';
  shopifyOrders: number;
  accepted: number;
  waiting: number;
  failed: number;
  /** Orders Metrico chose not to send (permission, shadow mode and similar rules). */
  excluded: number;
  /** Orders with no delivery record at all. */
  notQueued: number;
  /** Share of Shopify orders the platform has not accepted, whatever the reason. Null with no orders. */
  gapRate: number | null;
  /** Share neither accepted, waiting nor deliberately excluded: failed or never queued. This is the part to investigate. */
  unexplainedGapRate: number | null;
  basis: string;
}

function gapOf(row: OrderGapRow | undefined): PurchaseGap {
  const r = row ?? { orders: 0, accepted: 0, waiting: 0, failed: 0, excluded: 0, notQueued: 0 };
  return {
    state: r.orders > 0 ? 'KNOWN' : 'UNKNOWN',
    shopifyOrders: r.orders,
    accepted: r.accepted,
    waiting: r.waiting,
    failed: r.failed,
    excluded: r.excluded,
    notQueued: r.notQueued,
    gapRate: rate(r.orders - r.accepted, r.orders),
    unexplainedGapRate: rate(r.failed + r.notQueued, r.orders),
    basis: 'Non-test, non-cancelled Shopify orders from this installation. An order is accepted when at least one destination of the platform acknowledged its purchase. Acceptance is not ad attribution.',
  };
}

export type ProviderState = 'NO_DESTINATION' | 'SHADOW' | 'PAUSED' | 'LIVE';

export interface ProviderDeliveryHealth {
  provider: DeliveryProvider;
  state: ProviderState;
  activeDestinations: number;
  capabilities: (typeof EVENT_DELIVERY_CAPABILITIES)[DeliveryProvider];
  purchases: DeliveryCell;
  purchaseGap: PurchaseGap;
  match: MatchSummary;
  events: Array<{ eventName: string; supported: boolean } & DeliveryCell>;
  series: Array<{ date: string; eventName: string } & DeliveryCell>;
  /** One point for every day of the period, from Shopify orders: how many purchases the store had and how many this platform accepted. */
  purchaseSeries: Array<{ date: string; shopifyOrders: number; accepted: number; waiting: number; failed: number }>;
  alerts: string[];
}

/** Builds one provider's health from its delivery rows, its order gap row and its destination row. */
export function providerHealth(provider: DeliveryProvider, rows: DeliveryRow[], gap: OrderGapRow | undefined, destination: DestinationRow | undefined, days: string[], dailyGap: OrderGapDailyRow[] = []): ProviderDeliveryHealth {
  const mine = rows.filter((r) => r.provider === provider);
  const purchaseRows = mine.filter((r) => r.eventName === PURCHASE_EVENT);
  const purchases = finish(purchaseRows.reduce((cell, row) => (addRow(cell, row), cell), emptyCell()));

  const capabilities = EVENT_DELIVERY_CAPABILITIES[provider];
  const names = [...new Set([PURCHASE_EVENT, ...capabilities.funnelEvents, ...mine.map((r) => r.eventName)])];
  const events = names.map((eventName) => {
    const cell = finish(mine.filter((r) => r.eventName === eventName).reduce((c, row) => (addRow(c, row), c), emptyCell()));
    return { eventName, supported: eventName === PURCHASE_EVENT ? capabilities.purchaseEvents : capabilities.funnelEvents.includes(eventName), ...cell };
  });

  // A series point for every day with a record, including the zero-event days between them, so a silent day shows as silent.
  const series: ProviderDeliveryHealth['series'] = [];
  for (const eventName of names) {
    const withRecords = mine.filter((r) => r.eventName === eventName);
    if (withRecords.length === 0) continue;
    for (const date of days) {
      series.push({ date, eventName, ...finish(withRecords.filter((r) => r.day === date).reduce((c, row) => (addRow(c, row), c), emptyCell())) });
    }
  }

  const purchaseSeries = days.map((date) => {
    const row = dailyGap.find((r) => r.provider === provider && r.day === date);
    return { date, shopifyOrders: row?.orders ?? 0, accepted: row?.accepted ?? 0, waiting: row?.waiting ?? 0, failed: row?.failed ?? 0 };
  });

  const state: ProviderState = !destination || destination.active === 0 ? 'NO_DESTINATION' : destination.mode === 'SHADOW' ? 'SHADOW' : destination.mode === 'PAUSED' ? 'PAUSED' : 'LIVE';
  const purchaseGap = gapOf(gap);
  const alerts: string[] = [];
  if (state === 'LIVE') {
    if (purchases.overdue > 0) alerts.push('PURCHASES_OVERDUE');
    if (purchases.failed >= 5 && (purchases.failureRate ?? 0) >= 0.1) alerts.push('DELIVERY_FAILURE_RATE');
    if (purchases.failedByReason.CONNECTION_REAUTH_REQUIRED) alerts.push('CREDENTIAL_RECONNECT_REQUIRED');
    if (purchaseGap.shopifyOrders >= 5 && purchases.accepted === 0) alerts.push('NO_PURCHASES_RECEIVED');
  }
  return { provider, state, activeDestinations: destination?.active ?? 0, capabilities, purchases, purchaseGap, match: matchOf(mine.filter((r) => r.eventName === PURCHASE_EVENT)), events, series, purchaseSeries, alerts };
}

export const DELIVERY_HEALTH_CONTRACT_VERSION = '1';

export const DELIVERY_HEALTH_NOTES = [
  'Counts are Metrico’s delivery records. A platform accepting an event is not proof it matched a person or credited an ad.',
  'Purchases are Shopify truth. The gap compares Shopify orders with purchases a platform acknowledged.',
  'Platform match quality and duplicate counts are not read from the platforms, so they are Unknown, not zero.',
  'No customer data is returned: identifiers appear only as the share of events that carried each kind.',
];
