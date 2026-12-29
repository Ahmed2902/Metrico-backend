/**
 * Report readiness (AHM-215, applying the owner-approved partial-report rules, RPT-12 and the 2026-11-23 matrix).
 * Pure: no database. Every claim a report makes belongs to a section; every section names the sources it needs.
 *
 *  - A section whose REQUIRED source is not connected, never synced or needs attention is WITHHELD with the reason.
 *    Nothing is put in its place, and a missing number is never 0 (RPT-12).
 *  - A section whose required source is STALE is still produced, because no freshness threshold has been decided
 *    by the owner and one is not invented here. The report is PARTIAL and says which source is stale.
 *  - An OPTIONAL source that is not ready is disclosed and makes the report PARTIAL. It never withholds a section.
 *  - Courier evidence is required only by sections that depend on courier-confirmed outcomes. Shopify is the source of
 *    truth for commerce; a provider that is not connected never blocks an unrelated Shopify-only section.
 *  - COMPLETE: nothing withheld and nothing missing. PARTIAL: something is withheld or disclosed. BLOCKED: no section
 *    can be produced, so no snapshot is made.
 */
export type ReportSource = 'SHOPIFY' | 'COURIER' | 'META' | 'TIKTOK' | 'GOOGLE_ADS';
export type SourceState = 'READY' | 'STALE' | 'NOT_CONNECTED' | 'NEVER_SYNCED' | 'NEEDS_ATTENTION';

export interface SourceReadiness {
  source: ReportSource;
  state: SourceState;
  lastSuccessAt: string | null;
}

export interface SectionSpec {
  section: string;
  required: ReportSource[];
  optional: ReportSource[];
  /** One of these is enough. The others are only mentioned when they are connected and have a problem. */
  anyOf?: ReportSource[];
}

export type MissingSeverity = 'WITHHELD' | 'DISCLOSED';

export interface MissingItem {
  section: string;
  source: ReportSource;
  state: SourceState;
  severity: MissingSeverity;
  reason: string;
}

const REASONS: Record<Exclude<SourceState, 'READY'>, (source: string) => string> = {
  NOT_CONNECTED: (s) => `${s} is not connected`,
  NEVER_SYNCED: (s) => `${s} is connected but has never synced`,
  NEEDS_ATTENTION: (s) => `${s} needs attention (reconnect it)`,
  STALE: (s) => `${s} has not synced recently, so its numbers may be behind`,
};
const NAMES: Record<ReportSource, string> = { SHOPIFY: 'Shopify', COURIER: 'The courier (Bosta)', META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads' };

export interface ReportTypeSpec {
  type: string;
  title: string;
  sections: SectionSpec[];
}

export const REPORT_TYPES: Record<string, ReportTypeSpec> = {
  MONEY_SUMMARY: {
    type: 'MONEY_SUMMARY',
    title: 'Money summary',
    sections: [
      { section: 'money', required: ['SHOPIFY'], optional: [] },
      { section: 'commerce', required: ['SHOPIFY'], optional: [] },
    ],
  },
  DELIVERY_SUMMARY: {
    type: 'DELIVERY_SUMMARY',
    title: 'Delivery summary',
    sections: [
      { section: 'fulfilment', required: ['SHOPIFY'], optional: [] },
      { section: 'courierOutcomes', required: ['COURIER'], optional: [] },
    ],
  },
  WEEKLY_BUSINESS_REVIEW: {
    type: 'WEEKLY_BUSINESS_REVIEW',
    title: 'Weekly business review',
    sections: [
      { section: 'money', required: ['SHOPIFY'], optional: [] },
      { section: 'commerce', required: ['SHOPIFY'], optional: [] },
      { section: 'fulfilment', required: ['SHOPIFY'], optional: [] },
      { section: 'courierOutcomes', required: ['COURIER'], optional: [] },
      { section: 'dataQuality', required: [], optional: [] },
    ],
  },
};


REPORT_TYPES.DAILY_BRIEF = {
  type: 'DAILY_BRIEF',
  title: 'Daily brief',
  sections: [{ section: 'review', required: ['SHOPIFY'], optional: [] }],
};
REPORT_TYPES.WEEKLY_REVIEW = {
  type: 'WEEKLY_REVIEW',
  title: 'Weekly review',
  sections: [{ section: 'review', required: ['SHOPIFY'], optional: [] }],
};
REPORT_TYPES.MONTHLY_REVIEW = {
  type: 'MONTHLY_REVIEW',
  title: 'Monthly review',
  sections: [{ section: 'review', required: ['SHOPIFY'], optional: [] }],
};

/** One whole calendar month, the same answer as the profit and loss page (AHM-325). */
REPORT_TYPES.PROFIT_AND_LOSS = {
  type: 'PROFIT_AND_LOSS',
  title: 'Profit and loss',
  sections: [{ section: 'profitAndLoss', required: ['SHOPIFY'], optional: [] }],
};

const AD_SOURCES: ReportSource[] = ['META', 'TIKTOK', 'GOOGLE_ADS'];
/** Sections that are sheets (`sheet.ts`). */
REPORT_TYPES.ADS_REPORT = {
  type: 'ADS_REPORT',
  title: 'Ads report',
  sections: [{ section: 'adsReport', required: ['SHOPIFY'], optional: [], anyOf: AD_SOURCES }],
};
REPORT_TYPES.STOCK_REPORT = {
  type: 'STOCK_REPORT',
  title: 'Stock and reorder',
  sections: [{ section: 'stockReport', required: ['SHOPIFY'], optional: [] }],
};
REPORT_TYPES.PRODUCT_REPORT = {
  type: 'PRODUCT_REPORT',
  title: 'Product profit',
  sections: [{ section: 'productReport', required: ['SHOPIFY'], optional: [] }],
};
REPORT_TYPES.CUSTOMER_REPORT = {
  type: 'CUSTOMER_REPORT',
  title: 'Customers',
  sections: [{ section: 'customerReport', required: ['SHOPIFY'], optional: [] }],
};
/** What an accountant asks for after a month: the statement, the costs behind it and what is still open. */
REPORT_TYPES.MONTH_END_PACK = {
  type: 'MONTH_END_PACK',
  title: 'Month-end pack',
  sections: [
    { section: 'profitAndLoss', required: ['SHOPIFY'], optional: [] },
    { section: 'monthCosts', required: ['SHOPIFY'], optional: [] },
    { section: 'owedMoney', required: ['SHOPIFY'], optional: [] },
  ],
};

/** Reports built on the statement of one whole calendar month. */
export const isWholeMonthReport = (type: string) => type === 'PROFIT_AND_LOSS' || type === 'MONTH_END_PACK';

export const REPORT_TYPE_KEYS = Object.keys(REPORT_TYPES) as [string, ...string[]];

export interface Readiness {
  completeness: 'COMPLETE' | 'PARTIAL' | 'BLOCKED';
  produce: string[];
  withheld: string[];
  missing: MissingItem[];
}

export function assessReadiness(spec: ReportTypeSpec, sources: SourceReadiness[]): Readiness {
  const state = new Map(sources.map((s) => [s.source, s.state] as const));
  const missing: MissingItem[] = [];
  const produce: string[] = [];
  const withheld: string[] = [];

  for (const section of spec.sections) {
    let blocked = false;
    for (const source of section.required) {
      const s = state.get(source) ?? 'NOT_CONNECTED';
      if (s === 'READY') continue;
      const withhold = s !== 'STALE';
      if (withhold) blocked = true;
      missing.push({ section: section.section, source, state: s, severity: withhold ? 'WITHHELD' : 'DISCLOSED', reason: REASONS[s](NAMES[source]) });
    }
    const anyOf = section.anyOf ?? [];
    const connected = anyOf.filter((source) => !['NOT_CONNECTED', 'NEVER_SYNCED'].includes(state.get(source) ?? 'NOT_CONNECTED'));
    if (anyOf.length > 0 && connected.length === 0) {
      blocked = true;
      const waiting = anyOf.find((source) => state.get(source) === 'NEVER_SYNCED');
      missing.push({ section: section.section, source: waiting ?? anyOf[0]!, state: waiting ? 'NEVER_SYNCED' : 'NOT_CONNECTED', severity: 'WITHHELD', reason: waiting ? REASONS.NEVER_SYNCED(NAMES[waiting]) : 'No ad account is connected' });
    }
    for (const source of connected) {
      const s = state.get(source)!;
      if (s !== 'READY') missing.push({ section: section.section, source, state: s, severity: 'DISCLOSED', reason: REASONS[s](NAMES[source]) });
    }
    for (const source of section.optional) {
      const s = state.get(source) ?? 'NOT_CONNECTED';
      if (s === 'READY') continue;
      missing.push({ section: section.section, source, state: s, severity: 'DISCLOSED', reason: REASONS[s](NAMES[source]) });
    }
    (blocked ? withheld : produce).push(section.section);
  }

  const completeness = produce.length === 0 ? 'BLOCKED' : missing.length === 0 ? 'COMPLETE' : 'PARTIAL';
  return { completeness, produce, withheld, missing };
}
