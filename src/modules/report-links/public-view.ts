import { INTERNAL_PARTS } from '../reports/index.js';

/**
 * What a public report link may show (AHM-218). Pure: a stored snapshot goes in, the aggregate-only view comes out.
 *
 * A public link is read by someone outside the store (an agency, an investor), so the rule is an allow-list by shape:
 *  - Only numbers, states and short labels. Anything that names an order, shipment, customer, address, contact or internal
 *    user is removed wherever it appears, however deep.
 *  - Breakdown rows built from a handful of orders (`lowSample`) are removed and counted, because a row of two orders can
 *    identify a buyer even without a name.
 *  - What the store keeps for itself (`INTERNAL_PARTS`: what to do next, what was decided) is not part of it.
 *  - Internal navigation paths (`fix.path`, `fixPath`) and the ids of people who made the report are not part of it.
 * Snapshots are aggregate by construction; this is the second lock, and a test fails if either one lets an order id through.
 */
const REMOVED_KEYS = new Set(
  [
    'links', 'link', 'orderid', 'orderids', 'ordername', 'ordernames', 'orderexternalid', 'shopifyorderid', 'customer', 'customerid', 'customername',
    'customeremail', 'customerphone', 'email', 'phone', 'address', 'shippingaddress', 'billingaddress', 'firstname', 'lastname', 'fullname',
    ...INTERNAL_PARTS, 'trackingnumber', 'trackingnumbers', 'shipmentid', 'shipmentids', 'ip', 'ipaddress', 'userid', 'createdbyuserid', 'fix', 'fixpath',
  ],
);
const MAX_DEPTH = 8;

export interface PublicViewResult {
  value: unknown;
  /** How many low-sample rows were left out, so the reader knows the breakdown is not complete. */
  suppressed: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function aggregateOnly(input: unknown, depth = 0): PublicViewResult {
  if (depth > MAX_DEPTH) return { value: null, suppressed: 0 };
  if (Array.isArray(input)) {
    let suppressed = 0;
    const out: unknown[] = [];
    for (const item of input) {
      if (isRecord(item) && item.lowSample === true) {
        suppressed++;
        continue;
      }
      const inner = aggregateOnly(item, depth + 1);
      suppressed += inner.suppressed;
      out.push(inner.value);
    }
    return { value: out, suppressed };
  }
  if (isRecord(input)) {
    let suppressed = 0;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (REMOVED_KEYS.has(key.toLowerCase())) continue;
      const inner = aggregateOnly(value, depth + 1);
      suppressed += inner.suppressed;
      out[key] = inner.value;
      if (Array.isArray(value) && inner.suppressed > 0) out[`${key}SuppressedRows`] = inner.suppressed;
    }
    return { value: out, suppressed };
  }
  return { value: input, suppressed: 0 };
}

export interface SnapshotForPublic {
  type: string;
  title: string;
  period: { from: string; to: string; timezone: string };
  version: number;
  isLatest: boolean;
  completeness: string;
  courierMode: string;
  createdAt: Date | string;
  missing: unknown;
  sources: unknown;
  content: unknown;
}

export function publicReportView(snapshot: SnapshotForPublic, link: { expiresAt: Date | null }) {
  const missing = (Array.isArray(snapshot.missing) ? snapshot.missing : []).map((m) => {
    const row = isRecord(m) ? m : {};
    return { section: row.section ?? null, severity: row.severity ?? null, reason: row.reason ?? null };
  });
  const sources = (Array.isArray(snapshot.sources) ? snapshot.sources : []).map((s) => {
    const row = isRecord(s) ? s : {};
    return { source: row.source ?? null, state: row.state ?? null };
  });
  return {
    report: {
      type: snapshot.type,
      title: snapshot.title,
      period: snapshot.period,
      version: snapshot.version,
      isLatest: snapshot.isLatest,
      completeness: snapshot.completeness,
      courierMode: snapshot.courierMode,
      createdAt: snapshot.createdAt,
    },
    sources,
    missing,
    content: aggregateOnly(snapshot.content).value,
    link: { expiresAt: link.expiresAt },
    notice: 'Aggregate figures only. No customer, order or shipment details are included. A missing figure is shown as null or marked unavailable, never as zero.',
  };
}
