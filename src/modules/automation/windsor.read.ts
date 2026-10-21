import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../errors/app-error.js';
import { destinationFacts } from './windsor.destination.js';
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export const windsorInsightQuery = z
  .object({
    days: z.coerce
      .number()
      .pipe(z.union([z.literal(7), z.literal(28)]))
      .default(7),
    level: z.enum(['campaign', 'adset', 'ad']).default('campaign'),
    accountId: z
      .string()
      .regex(/^(?:act_)?\d{1,30}$/)
      .optional(),
    entityId: z
      .string()
      .regex(/^\d{1,30}$/)
      .optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
type Fact = {
  level: string;
  entityId: string;
  reportDate: Date;
  currency: string;
  metrics: unknown;
};
const Decimal = Prisma.Decimal.clone({ precision: 40 });
const decimal = (v: unknown) =>
  typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v) ? new Decimal(v) : null;
function action(metrics: Record<string, unknown>, field: string, type: string) {
  const list = metrics[field];
  if (!Array.isArray(list)) return null;
  const found = list.map(object).find((v) => v.action_type === type);
  return found ? decimal(found.value) : null;
}
export function windsorMetrics(facts: Fact[]) {
  const sum = (key: string) => {
    if (!facts.length) return null;
    let result = new Decimal(0);
    for (const f of facts) {
      const n = decimal(object(f.metrics)[key]);
      if (!n) return null;
      result = result.plus(n);
    }
    return result;
  };
  const sumAction = (field: string) => {
    if (!facts.length) return null;
    let result = new Decimal(0);
    for (const f of facts) {
      const n = action(object(f.metrics), field, 'offsite_conversion.fb_pixel_purchase');
      if (!n) return null;
      result = result.plus(n);
    }
    return result;
  };
  const spend = sum('spend'),
    impressions = sum('impressions'),
    clicks = sum('clicks'),
    purchases = sumAction('actions'),
    purchaseValue = sumAction('action_values');
  return {
    spend: spend?.toString() ?? null,
    impressions: impressions?.toString() ?? null,
    clicks: clicks?.toString() ?? null,
    ctr:
      impressions?.gt(0) && clicks
        ? clicks.div(impressions).mul(100).toDecimalPlaces(4).toString()
        : null,
    cpc: clicks?.gt(0) && spend ? spend.div(clicks).toDecimalPlaces(6).toString() : null,
    websitePurchases: purchases?.toString() ?? null,
    websitePurchaseValue: purchaseValue?.toString() ?? null,
    websiteRoas:
      spend?.gt(0) && purchaseValue ? purchaseValue.div(spend).toDecimalPlaces(4).toString() : null,
  };
}
export function windsorHierarchy(facts: Fact[], level: 'campaign' | 'adset' | 'ad') {
  const key = level === 'campaign' ? 'campaign_id' : level === 'adset' ? 'adset_id' : 'ad_id';
  const nameKey =
    level === 'campaign' ? 'campaign_name' : level === 'adset' ? 'adset_name' : 'ad_name';
  const groups = new Map<string, Fact[]>();
  for (const fact of facts) {
    if (fact.level !== 'ad') continue;
    const m = object(fact.metrics),
      id = m[key];
    if (typeof id !== 'string') continue;
    const group = groups.get(id) ?? [];
    group.push(fact);
    groups.set(id, group);
  }
  return [...groups]
    .map(([id, rows]) => {
      const latest = object(
        [...rows].sort((a, b) => b.reportDate.getTime() - a.reportDate.getTime())[0]!.metrics,
      );
      return {
        id,
        name: typeof latest[nameKey] === 'string' ? latest[nameKey] : id,
        campaignId: latest.campaign_id ?? null,
        campaignName: latest.campaign_name ?? null,
        adsetId: latest.adset_id ?? null,
        adsetName: latest.adset_name ?? null,
        currency: rows[0]!.currency,
        daysObserved: new Set(rows.map((r) => r.reportDate.toISOString())).size,
        observations: rows.length,
        metrics: windsorMetrics(rows),
      };
    })
    .sort(
      (a, b) =>
        new Prisma.Decimal(b.metrics.spend ?? 0).comparedTo(a.metrics.spend ?? 0) ||
        a.id.localeCompare(b.id),
    );
}

export class WindsorMetaReadService {
  async insights(storeId: string, input: z.infer<typeof windsorInsightQuery>) {
    const connectionQuery = {
      where: { storeId },
      select: {
        accountId: true,
        authorizedAt: true,
        store: { select: { shopifyConnection: { select: { status: true } } } },
      },
    } as const;
    const connection = await prisma.windsorMetaConnection.findUnique(connectionQuery);
    const boundAccount =
      connection?.authorizedAt && connection.store.shopifyConnection?.status === 'ACTIVE'
        ? connection.accountId
        : null;
    const accountId = input.accountId?.replace(/^act_/, '') ?? boundAccount;
    if (input.accountId && (!boundAccount || accountId !== boundAccount))
      throw new AppError(
        'This account is not connected to this store.',
        404,
        'WINDSOR_ACCOUNT_NOT_IMPORTED',
      );
    const accountsQuery = {
      by: ['accountId', 'currency'] as Array<'accountId' | 'currency'>,
      where: { accountId: { in: boundAccount ? [boundAccount, `act_${boundAccount}`] : [] } },
      _max: { reportDate: true, receivedAt: true },
    } as const;
    const accounts = boundAccount
      ? await prisma.windsorMetaDestinationRow.groupBy(accountsQuery)
      : [];
    // A destination is shared; only the authenticated store's verified binding grants access.
    const available = accounts.filter((a) => a.accountId.replace(/^act_/, '') === accountId);
    const latest = available.reduce<Date | null>(
      (last, a) => (!last || a._max.reportDate! > last ? a._max.reportDate : last),
      null,
    );
    const to = latest ?? new Date(new Date().toISOString().slice(0, 10)),
      from = new Date(to.getTime() - (input.days - 1) * 86_400_000);
    const factQuery = {
      where: {
        accountId: { in: boundAccount ? [boundAccount, `act_${boundAccount}`] : [] },
        reportDate: { gte: from, lte: to },
      },
      orderBy: [{ reportDate: 'desc' as const }, { adId: 'asc' as const }],
      take: 20001,
    };
    const rows = boundAccount ? await prisma.windsorMetaDestinationRow.findMany(factQuery) : [];
    const facts = destinationFacts(rows);
    if (
      new Set(facts.map((r) => `${r.entityId}:${r.reportDate.toISOString()}`)).size !== facts.length
    )
      throw new AppError(
        'The destination contains duplicate ad/day rows under different account ID formats.',
        409,
        'WINDSOR_DESTINATION_DUPLICATE',
      );
    if (facts.length > 20000)
      throw new AppError(
        'This reporting window is too large. Select seven days.',
        409,
        'WINDSOR_VIEW_TOO_LARGE',
      );
    if (new Set(facts.map((r) => r.currency)).size > 1)
      throw new AppError(
        'These reports contain conflicting account currencies.',
        409,
        'WINDSOR_CURRENCY_CONFLICT',
      );
    const allItems = windsorHierarchy(facts, input.level);
    const items = input.entityId ? allItems.filter((r) => r.id === input.entityId) : allItems;
    const detailFacts = input.entityId
      ? facts.filter(
          (r) =>
            r.level === 'ad' &&
            String(
              object(r.metrics)[
                input.level === 'campaign'
                  ? 'campaign_id'
                  : input.level === 'adset'
                    ? 'adset_id'
                    : 'ad_id'
              ],
            ) === input.entityId,
        )
      : [];
    const series = new Map<string, Fact[]>();
    for (const fact of input.entityId ? detailFacts : facts) {
      const day = fact.reportDate.toISOString().slice(0, 10),
        group = series.get(day) ?? [];
      group.push(fact);
      series.set(day, group);
    }
    return {
      source: 'META_VIA_WINDSOR',
      accountId,
      accounts: [
        ...(boundAccount && !accounts.some((a) => a.accountId.replace(/^act_/, '') === boundAccount)
          ? [{ accountId: boundAccount, currency: null }]
          : []),
        ...new Map(
          accounts.map((a) => [
            a.accountId.replace(/^act_/, ''),
            { accountId: a.accountId.replace(/^act_/, ''), currency: a.currency },
          ]),
        ).values(),
      ],
      currency: facts[0]?.currency ?? null,
      window: {
        from: from.toISOString().slice(0, 10),
        to: to.toISOString().slice(0, 10),
        days: input.days,
      },
      lastSyncAt: available.reduce<Date | null>(
        (last, a) => (!last || a._max.receivedAt! > last ? a._max.receivedAt : last),
        null,
      ),
      deliveryMode: 'WINDSOR_DESTINATION',
      summaryBasis: 'AD_DAY',
      lastError: null,
      coverage: {
        accountDays: new Set(facts.map((r) => r.reportDate.toISOString())).size,
        requestedDays: input.days,
        adObservations: facts.length,
      },
      summary: windsorMetrics(input.entityId ? detailFacts : facts),
      level: input.level,
      items: items.slice((input.page - 1) * input.pageSize, input.page * input.pageSize),
      pagination: { page: input.page, pageSize: input.pageSize, total: items.length },
      series: [...series]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, rows]) => ({
          date,
          metrics: windsorMetrics(rows),
          reach: null,
        })),
      observations:
        input.level === 'ad' && input.entityId
          ? detailFacts.map((f) => ({
              date: f.reportDate.toISOString().slice(0, 10),
              metrics: f.metrics,
            }))
          : [],
      limitations: [
        'Windsor writes its scheduled destination directly to Supabase. Metrico only reads these reports; it does not fetch or save them.',
        'All totals use additive ad/day observations from the destination, including campaign and ad-set summaries.',
        'Account reach and unique metrics are unavailable from this ad-level export and are not added across ads or days.',
        'Missing purchase action entries remain unknown; ROAS appears only when all included observations have explicit website purchase values.',
        'Meta-attributed values are separate from Shopify sales. Budgets, delivery statuses and creative assets are not present in these report snapshots.',
      ],
    };
  }
}
