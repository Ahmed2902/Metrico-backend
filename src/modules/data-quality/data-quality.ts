/**
 * Central Data Quality (AHM-220). One list of everything that makes a number less trustworthy, with what to do.
 * Pure: the service reads the sources, these functions turn each source's output into items and score the areas.
 *
 * An item is only created from something that is really known. A source that cannot be read makes its area
 * `UNAVAILABLE` with the reason; it never makes the area look clean.
 *
 * Trust score (per area, 0 to 100): start at 100 and subtract 40 for each CRITICAL item and 20 for each WARNING
 * item, never below 0. INFO items do not change the score. An area with no readable source has no score (null).
 * The overall score is the plain mean of the areas that have one, rounded; it is null when none do.
 */
import { providerName } from '../../lib/provider-names.js';

export type DqArea = 'COSTS' | 'PAYMENT_FEES' | 'SHIPPING' | 'SYNC' | 'FX' | 'ADVERTISING' | 'DELIVERY' | 'REGIONS';
export type DqSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export interface DqItem {
  id: string;
  area: DqArea;
  code: string;
  severity: DqSeverity;
  title: string;
  message: string;
  /** How many were affected, in `unit`. null when it is not a count. */
  count: number | null;
  unit: 'orders' | 'units' | 'shipments' | 'integrations' | 'currencies' | null;
  /** Money affected where it can be known. null means Unknown, never 0. */
  moneyAffected: { amount: number; currencyCode: string } | null;
  fix: { label: string; path: string } | null;
}

export const SCORE_PENALTY: Record<DqSeverity, number> = { INFO: 0, WARNING: 20, CRITICAL: 40 };
export const AREAS: readonly DqArea[] = ['COSTS', 'PAYMENT_FEES', 'SHIPPING', 'SYNC', 'FX', 'ADVERTISING', 'DELIVERY', 'REGIONS'];

export type AreaState = { state: 'AVAILABLE' } | { state: 'UNAVAILABLE'; reason: string };

export function areaScores(items: DqItem[], states: Record<DqArea, AreaState>) {
  const scores = AREAS.map((area) => {
    const state = states[area];
    if (state.state === 'UNAVAILABLE') return { area, state: 'UNAVAILABLE' as const, reason: state.reason, score: null, items: 0 };
    const mine = items.filter((i) => i.area === area);
    const score = Math.max(0, 100 - mine.reduce((sum, i) => sum + SCORE_PENALTY[i.severity], 0));
    return { area, state: 'AVAILABLE' as const, reason: null, score, items: mine.length };
  });
  const known = scores.flatMap((s) => (s.score === null ? [] : [s.score]));
  const overall = known.length === 0 ? null : Math.round(known.reduce((a, b) => a + b, 0) / known.length);
  return { areas: scores, overall };
}

const item = (i: Omit<DqItem, 'id' | 'moneyAffected'> & { moneyAffected?: DqItem['moneyAffected'] }): DqItem => ({
  ...i,
  moneyAffected: i.moneyAffected ?? null,
  id: `${i.area}:${i.code}`,
});
const pct = (n: number) => `${Math.round(n * 100)}%`;
const SETTINGS_COSTS = { label: 'Set costs', path: '/app/settings?tab=costs' };

export function costItems(c: { orders: number; units: number; unitsUnknown: number; unitCoverage: number | null }): DqItem[] {
  if (c.units === 0 || c.unitsUnknown === 0 || c.unitCoverage === null) return [];
  const severity: DqSeverity = c.unitCoverage < 0.5 ? 'CRITICAL' : c.unitCoverage < 0.9 ? 'WARNING' : 'INFO';
  return [
    item({
      area: 'COSTS', code: 'COGS_MISSING', severity, title: 'Product costs are missing',
      message: `${pct(c.unitCoverage)} of units sold have a cost. Profit and margin are Partial until the rest are set.`,
      count: c.unitsUnknown, unit: 'units', fix: SETTINGS_COSTS,
    }),
  ];
}

export function paymentFeeItems(rows: Array<{ code: string; orders: number; message: string }>): DqItem[] {
  return rows.map((r) =>
    item({
      area: 'PAYMENT_FEES', code: r.code, severity: r.code === 'SHOPIFY_PAYMENTS_FEES_ESTIMATED' ? 'INFO' : 'WARNING',
      title: r.code === 'SHOPIFY_PAYMENTS_FEES_ESTIMATED' ? 'Payment fees are estimated' : 'Payment fees are Unknown',
      message: r.message, count: r.orders, unit: 'orders', fix: { label: 'Set payment fees', path: '/app/settings?tab=costs' },
    }),
  );
}

export function shippingItems(rows: Array<{ code: string; orders: number; message: string }>): DqItem[] {
  return rows.map((r) =>
    item({
      area: 'SHIPPING', code: r.code, severity: 'WARNING', title: 'Shipping cost is Unknown',
      message: r.message, count: r.orders, unit: 'orders',
      fix: r.code === 'COURIER_SHIPMENT_NOT_LINKED' ? { label: 'Link shipments', path: '/app/delivery?tab=unmatched' } : { label: 'Set shipping cost', path: '/app/settings?tab=shipping' },
    }),
  );
}

const SYNC_TEXT: Record<string, { severity: DqSeverity; title: string; message: (p: string) => string }> = {
  NEVER_SYNCED: { severity: 'CRITICAL', title: 'Never synced', message: (p) => `${p} is connected but has never synced, so nothing from it is in your numbers yet.` },
  STALE: { severity: 'WARNING', title: 'Sync is stale', message: (p) => `${p} has not synced recently, so its numbers may be behind and recommendations from it are held back.` },
  NOT_ACTIVE: { severity: 'CRITICAL', title: 'Connection needs attention', message: (p) => `${p} is not active. Reconnect it to bring its data back.` },
  BUDGET_PAUSED: { severity: 'WARNING', title: 'Sync paused by the daily budget', message: (p) => `${p} reached its daily data budget and is paused until it resets.` },
};

export function syncItems(integrations: Array<{ provider: string; alerts: string[] }>): DqItem[] {
  return integrations.flatMap((integration) =>
    integration.alerts.flatMap((alert) => {
      const text = SYNC_TEXT[alert];
      if (!text) return [];
      return [item({
        area: 'SYNC', code: `${alert}:${integration.provider}`, severity: text.severity, title: `${providerName(integration.provider)}: ${text.title}`,
        message: text.message(providerName(integration.provider)), count: 1, unit: 'integrations', fix: { label: 'Open integrations', path: '/app/integrations' },
      })];
    }),
  );
}

export function fxItems(missingCurrencies: string[], storeCurrency: string): DqItem[] {
  if (missingCurrencies.length === 0) return [];
  return [item({
    area: 'FX', code: 'FX_RATE_UNAVAILABLE', severity: 'WARNING', title: 'Exchange rate unavailable',
    message: `No recent exchange rate from ${missingCurrencies.join(', ')} to ${storeCurrency}, so ad spend in that currency cannot be combined with your sales. It stays separate and Unknown in totals.`,
    count: missingCurrencies.length, unit: 'currencies', fix: null,
  })];
}

export function capabilityItems(connectedProviders: string[]): DqItem[] {
  if (!connectedProviders.includes('GOOGLE_ADS')) return [];
  return [item({
    area: 'ADVERTISING', code: 'GOOGLE_ADS_NO_VIDEO_HOOK_HOLD', severity: 'INFO', title: 'Google Ads has no hook or hold data',
    message: 'Google Ads does not report hook rate or hold rate. Creative video analysis for it shows views and watch milestones only, and device breakdown is Unknown.',
    count: null, unit: null, fix: null,
  })];
}

export function courierItems(mode: 'none' | 'bosta', health: { items: Array<{ code: string; severity: 'INFO' | 'WARNING'; title: string; message: string; count: number }> } | null): DqItem[] {
  if (mode === 'none') {
    return [item({
      area: 'DELIVERY', code: 'DELIVERY_NEEDS_COURIER', severity: 'INFO', title: 'Delivery outcomes need a courier',
      message: 'Connect a courier (Bosta) to see delivery, return and refusal outcomes. Until then revenue uses your assumed-revenue setting.',
      count: null, unit: null, fix: { label: 'Connect a courier', path: '/app/integrations' },
    })];
  }
  return (health?.items ?? []).map((h) =>
    item({
      area: 'DELIVERY', code: h.code, severity: h.severity === 'WARNING' ? 'WARNING' : 'INFO', title: h.title, message: h.message,
      count: h.count, unit: h.code === 'FULFILLED_ORDER_NO_SHIPMENT' ? 'orders' : 'shipments', fix: { label: 'Review shipments', path: '/app/delivery?tab=health' },
    }),
  );
}

/** Courier charges above the merchant's expected rates, or a prompt to add the rates (AHM-275). Nothing without a courier. */
export function courierFeeItems(read: {
  state: 'NO_COURIER' | 'NO_RATE_CARD' | 'CHECKED';
  flags: Array<{ difference: number; currencyCode: string }>;
  totals: { byCurrency: Array<{ currencyCode: string; overcharged: number }> };
}): DqItem[] {
  const fix = { label: 'Review fees', path: '/app/settings?tab=costs' };
  if (read.state === 'NO_RATE_CARD')
    return [item({
      area: 'DELIVERY', code: 'COURIER_RATE_CARD_MISSING', severity: 'INFO', title: 'Add your expected courier fees',
      message: 'Enter the delivery, return and cash-on-delivery fees you expect, and Metrico will flag any courier charge above them.',
      count: null, unit: null, fix: { label: 'Add expected fees', path: '/app/settings?tab=costs' },
    })];
  if (read.state !== 'CHECKED' || read.flags.length === 0) return [];
  const single = read.totals.byCurrency.length === 1 ? read.totals.byCurrency[0]! : null;
  return [item({
    area: 'DELIVERY', code: 'COURIER_FEE_OVERCHARGE', severity: 'WARNING', title: 'The courier charged more than your expected fees',
    message: `${read.flags.length} charge${read.flags.length === 1 ? ' is' : 's are'} above the fees you set${single ? `, ${single.overcharged.toLocaleString('en-US')} ${single.currencyCode} more than expected` : ''}. Each one names the parcel, what was expected and what was charged.`,
    count: read.flags.length, unit: 'shipments', fix,
    ...(single ? { moneyAffected: { amount: single.overcharged, currencyCode: single.currencyCode } } : {}),
  })];
}

export function regionItems(r: { orders: number; unknownRegion: { orders: number; notSynced: number } }): DqItem[] {
  if (r.orders === 0 || r.unknownRegion.orders === 0) return [];
  const share = r.unknownRegion.orders / r.orders;
  return [item({
    area: 'REGIONS', code: 'UNKNOWN_REGION', severity: share >= 0.5 ? 'WARNING' : 'INFO', title: 'Some orders have no region',
    message: `${pct(share)} of orders have no region${r.unknownRegion.notSynced > 0 ? ` (${r.unknownRegion.notSynced} were never captured)` : ''}. Region views group them as Unknown region.`,
    count: r.unknownRegion.orders, unit: 'orders', fix: null,
  })];
}
