import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../errors/app-error.js';
import { object } from './make.client.js';

export const makeInsightQuery = z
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
export const makeDeliveryQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    status: z.enum(['PENDING', 'PROCESSING', 'RETRY', 'DELIVERED', 'DEAD', 'SKIPPED']).optional(),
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
export function makeMetrics(facts: Fact[]) {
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
export function makeHierarchy(facts: Fact[], level: 'campaign' | 'adset' | 'ad') {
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
        metrics: makeMetrics(rows),
      };
    })
    .sort(
      (a, b) =>
        new Prisma.Decimal(b.metrics.spend ?? 0).comparedTo(a.metrics.spend ?? 0) ||
        a.id.localeCompare(b.id),
    );
}

export class MakeMetaReadService {
  constructor(private readonly source: 'make' | 'windsor' = 'make') {}
  async insights(storeId: string, input: z.infer<typeof makeInsightQuery>) {
    const connectionQuery = {
      where: { storeId },
      select: { accountId: true, reportingEnabled: true, lastSyncAt: true, lastError: true },
    } as const;
    const accountsQuery = {
      by: ['accountId', 'currency'] as Array<'accountId' | 'currency'>,
      where: { storeId },
      _max: { reportDate: true },
    } as const;
    const [connection, accounts] = await Promise.all([
      this.source === 'windsor'
        ? prisma.windsorMetaConnection.findUnique(connectionQuery)
        : prisma.makeMetaConnection.findUnique(connectionQuery),
      this.source === 'windsor'
        ? prisma.windsorMetaFact.groupBy(accountsQuery)
        : prisma.makeMetaFact.groupBy(accountsQuery),
    ]);
    const accountId =
      (input.accountId ?? connection?.accountId ?? accounts[0]?.accountId)?.replace(/^act_/, '') ??
      null;
    // A caller can select only this store's own imported account history.
    const available = accounts.filter((a) => a.accountId.replace(/^act_/, '') === accountId);
    if (
      input.accountId &&
      !available.length &&
      accountId !== connection?.accountId?.replace(/^act_/, '')
    )
      throw new AppError(
        'This account is not connected or imported for this store.',
        404,
        'MAKE_ACCOUNT_NOT_IMPORTED',
      );
    const latest = available.reduce<Date | null>(
      (last, a) => (!last || a._max.reportDate! > last ? a._max.reportDate : last),
      null,
    );
    const to = latest ?? new Date(new Date().toISOString().slice(0, 10)),
      from = new Date(to.getTime() - (input.days - 1) * 86_400_000);
    const factQuery = {
      where: { storeId, accountId: accountId ?? '', reportDate: { gte: from, lte: to } },
      orderBy: [{ reportDate: 'desc' as const }, { entityId: 'asc' as const }],
      take: 20001,
    };
    const facts = accountId
      ? await (this.source === 'windsor'
          ? prisma.windsorMetaFact.findMany(factQuery)
          : prisma.makeMetaFact.findMany(factQuery))
      : [];
    if (facts.length > 20000)
      throw new AppError(
        'This reporting window is too large. Select seven days.',
        409,
        'MAKE_VIEW_TOO_LARGE',
      );
    if (new Set(facts.map((r) => r.currency)).size > 1)
      throw new AppError(
        'These reports contain conflicting account currencies.',
        409,
        'MAKE_CURRENCY_CONFLICT',
      );
    const accountFacts = facts.filter((r) => r.level === 'account'),
      allItems = makeHierarchy(facts, input.level);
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
    for (const fact of input.entityId ? detailFacts : accountFacts) {
      const day = fact.reportDate.toISOString().slice(0, 10),
        group = series.get(day) ?? [];
      group.push(fact);
      series.set(day, group);
    }
    return {
      source: this.source === 'windsor' ? 'META_VIA_WINDSOR' : 'META_VIA_MAKE',
      accountId,
      accounts: [
        ...(connection?.accountId &&
        !accounts.some((a) => a.accountId === connection.accountId!.replace(/^act_/, ''))
          ? [{ accountId: connection.accountId.replace(/^act_/, ''), currency: null }]
          : []),
        ...accounts.map((a) => ({ accountId: a.accountId, currency: a.currency })),
      ],
      currency: facts[0]?.currency ?? null,
      window: {
        from: from.toISOString().slice(0, 10),
        to: to.toISOString().slice(0, 10),
        days: input.days,
      },
      lastSyncAt: connection?.lastSyncAt ?? null,
      reportingEnabled: connection?.reportingEnabled ?? false,
      lastError: connection?.lastError ?? null,
      coverage: {
        accountDays: accountFacts.length,
        requestedDays: input.days,
        adObservations: facts.length - accountFacts.length,
      },
      summary: makeMetrics(input.entityId ? detailFacts : accountFacts),
      level: input.level,
      items: items.slice((input.page - 1) * input.pageSize, input.page * input.pageSize),
      pagination: { page: input.page, pageSize: input.pageSize, total: items.length },
      series: [...series]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, rows]) => ({
          date,
          metrics: makeMetrics(rows),
          reach:
            !input.entityId && rows.length === 1 ? (object(rows[0]!.metrics).reach ?? null) : null,
        })),
      observations:
        input.level === 'ad' && input.entityId
          ? detailFacts.map((f) => ({
              date: f.reportDate.toISOString().slice(0, 10),
              metrics: f.metrics,
            }))
          : [],
      limitations: [
        this.source === 'windsor'
          ? 'Views read saved Windsor reports and do not call the provider.'
          : 'Views read saved reports and do not execute Make.',
        'Campaign and ad-set totals use additive ad/day observations; account totals use separate account/day reports.',
        'Reach and unique metrics are not added across ads or days.',
        'Missing purchase action entries remain unknown; ROAS appears only when all included observations have explicit website purchase values.',
        'Meta-attributed values are separate from Shopify sales. Budgets, delivery statuses and creative assets are not present in these report snapshots.',
      ],
    };
  }
  async deliveries(storeId: string, input: z.infer<typeof makeDeliveryQuery>) {
    const where = {
      storeId,
      provider: 'META' as const,
      destination: { configJson: { path: ['authSource'], equals: 'MAKE_CONNECTION' } },
      ...(input.status ? { status: input.status } : {}),
    };
    const [items, total, counts] = await Promise.all([
      prisma.conversionDelivery.findMany({
        where,
        select: {
          id: true,
          eventKey: true,
          eventName: true,
          eventAt: true,
          value: true,
          currencyCode: true,
          status: true,
          attempts: true,
          deliveredAt: true,
          reasonCode: true,
          lastError: true,
          providerRequestId: true,
          shopifyOrderId: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (input.page - 1) * 25,
        take: 25,
      }),
      prisma.conversionDelivery.count({ where }),
      prisma.conversionDelivery.groupBy({
        by: ['status'],
        where: {
          storeId,
          provider: 'META',
          destination: { configJson: { path: ['authSource'], equals: 'MAKE_CONNECTION' } },
        },
        _count: true,
      }),
    ]);
    return { items, total, page: input.page, pageSize: 25, counts };
  }
}
export const makeMetaReadService = new MakeMetaReadService();

export class WindsorMetaReadService extends MakeMetaReadService {
  constructor() {
    super('windsor');
  }
}
