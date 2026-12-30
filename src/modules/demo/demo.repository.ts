import type { Prisma } from '../../generated/prisma/client.js';
import { livePrisma, prisma } from '../../lib/prisma.js';
import { DEMO_PRODUCT_LIMIT } from './demo.config.js';

export class DemoCatalogRepository {
  findStore(storeId: string) {
    return livePrisma.store.findUnique({
      where: { id: storeId },
      select: {
        id: true,
        name: true,
        shopifyShopId: true,
        myshopifyDomain: true,
        currencyCode: true,
        ianaTimezone: true,
      },
    });
  }

  findProducts(storeId: string) {
    return livePrisma.product.findMany({
      where: { storeId, deletedAt: null, variants: { some: { storeId, deletedAt: null } } },
      select: {
        id: true,
        shopifyProductId: true,
        title: true,
        handle: true,
        rawJson: true,
        variants: {
          where: { storeId, deletedAt: null },
          select: { id: true, shopifyVariantId: true, title: true, price: true, sku: true },
          orderBy: { id: 'asc' },
          take: 1,
        },
      },
      orderBy: { id: 'asc' },
      take: DEMO_PRODUCT_LIMIT,
    });
  }

  /** Remembered at most once an hour, so a page with twenty reads writes nothing twenty times. */
  async opened(storeId: string, at: Date) {
    await livePrisma.store.updateMany({
      where: { id: storeId, OR: [{ demoOpenedAt: null }, { demoOpenedAt: { lt: new Date(at.getTime() - 3_600_000) } }] },
      data: { demoOpenedAt: at },
    });
  }

  /** The stores whose demo is likely to be opened: last opened first, then the newest stores, who have nothing of their own to look at yet. */
  likelyToOpen(take: number) {
    return livePrisma.store.findMany({
      where: { products: { some: { deletedAt: null, variants: { some: { deletedAt: null } } } } },
      select: { id: true },
      orderBy: [{ demoOpenedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take,
    });
  }
}

export const demoCatalogRepository = new DemoCatalogRepository();

export interface DemoSend { scheduleId: string; dueAt: Date; reportId: string; period: { from: string; to: string }; result: 'SENT' | 'SENT_PARTIAL' | 'FAILED'; error?: string }
/**
 * The sends of the demo's scheduled reports, newest last. Only their history is written: no email is ever sent from here.
 * Adds two schedules to the weekly and monthly review: a daily one with a PDF and a paused one.
 */
export async function seedDemoReportSends(storeId: string, input: { sends: DemoSend[]; next: Record<string, Date>; schedules: Array<{ id: string; reportType: string; frequency: 'DAILY' | 'WEEKLY'; weekday: number | null; sendHour: number; enabled: boolean; recipients: Array<{ email: string; unsubscribedAt: Date | null }> }> }) {
  for (const { recipients, ...schedule } of input.schedules)
    await prisma.reportSchedule.create({ data: { ...schedule, storeId, sendMinute: 0, format: 'EMAIL_PDF', nextSendAt: input.next[schedule.id]!, recipients: { create: recipients } } });
  await prisma.reportDelivery.createMany({
    data: input.sends.map((s) => ({
      scheduleId: s.scheduleId, dueAt: s.dueAt, status: 'DONE' as const, attempts: s.result === 'FAILED' ? 5 : 1, nextAttemptAt: s.dueAt, result: s.result, lastError: s.error ?? null, reportId: s.reportId,
      periodFrom: new Date(s.period.from), periodTo: new Date(s.period.to), finishedAt: new Date(s.dueAt.getTime() + (s.result === 'FAILED' ? 75 : 1) * 60_000), createdAt: s.dueAt,
    })),
  });
  const last = new Map(input.sends.map((s) => [s.scheduleId, s]));
  for (const [id, nextSendAt] of Object.entries(input.next)) {
    const send = last.get(id);
    await prisma.reportSchedule.updateMany({ where: { id, storeId }, data: { nextSendAt, ...(send ? { lastRunAt: send.dueAt, lastResult: send.result, lastError: send.error ?? null, lastReportId: send.reportId } : {}) } });
  }
}

/** The report emails of the demo that `demo.brain.ts` turned on. */
export const demoReportSchedules = (storeId: string) => prisma.reportSchedule.findMany({ where: { storeId }, include: { store: { select: { ianaTimezone: true } } } });

/** What the earlier advice of the demo is about: a campaign that got more budget four weeks ago and the two products that sell every day. Reads the demo store. */
export async function demoAdviceSubjects(storeId: string) {
  const [campaign, stock] = await Promise.all([
    prisma.advertisingCampaign.findFirst({ where: { account: { storeId }, providerEntityId: 'demo-campaign-1' }, select: { id: true, name: true } }),
    prisma.inventoryForecastSnapshot.findMany({ where: { storeId }, distinct: ['variantId'], orderBy: { variantId: 'asc' }, select: { variant: { select: { id: true, product: { select: { title: true } } } } } }),
  ]);
  const products = stock.map(({ variant }) => ({ id: variant.id, name: variant.product.title }));
  return { campaign, restocked: products[0] ?? null, waiting: products[1] ?? null };
}

/** What the notes, the history and the alerts of the demo are about, so they name the products, campaigns and links that are really in it. */
export async function demoRecordSubjects(storeId: string) {
  const adProduct = (ad: string) =>
    prisma.advertisingProductMapping.findFirst({ where: { ad: { providerEntityId: ad, account: { storeId } }, validUntil: null }, select: { product: { select: { id: true, title: true } } } }).then((m) => m?.product ?? null);
  const [store, advice, raised, cut, failing, tiktok, links, courier, gateway] = await Promise.all([
    prisma.store.findUniqueOrThrow({ where: { id: storeId }, select: { ianaTimezone: true, currencyCode: true } }),
    demoAdviceSubjects(storeId),
    // The first two products are the ones whose price changed (demo.fixture.ts); the first campaign advertises both.
    adProduct('demo-ad-0-0-0'),
    adProduct('demo-ad-0-0-1'),
    prisma.advertisingCampaign.findFirst({ where: { account: { storeId }, providerEntityId: 'demo-campaign-4' }, select: { id: true, name: true } }),
    prisma.advertisingAccount.findFirst({ where: { storeId, provider: 'TIKTOK' }, select: { id: true, providerEntityId: true, name: true, currency: true } }),
    prisma.reportPublicLink.findMany({ where: { storeId }, orderBy: { createdAt: 'asc' }, select: { id: true, createdAt: true, revokedAt: true } }),
    prisma.courierConnection.findFirst({ where: { storeId }, select: { createdAt: true } }),
    prisma.paymentGatewayConnection.findFirst({ where: { storeId }, select: { provider: true, createdAt: true } }),
  ]);
  const spendOn = async (where: Prisma.AdvertisingDailyMetricWhereInput, day: string) =>
    Number((await prisma.advertisingDailyMetric.aggregate({ where: { ...where, date: new Date(`${day}T00:00:00Z`) }, _sum: { spend: true } }))._sum.spend ?? 0);
  return {
    store, raised, cut: cut && cut.id !== raised?.id ? cut : null, campaign: advice.campaign, waiting: advice.waiting, failing, tiktok, links, courier, gateway,
    failingSpend: (day: string) => (failing ? spendOn({ campaignId: failing.id, level: 'CAMPAIGN' }, day) : Promise.resolve(0)),
    tiktokSpend: (day: string) => (tiktok ? spendOn({ accountId: tiktok.id, level: 'ACCOUNT' }, day) : Promise.resolve(0)),
  };
}

/** Notes, history and alerts as they would have been written on their day. The switch for all alerts is on, as it is for a store that uses them. */
export async function seedDemoRecords(storeId: string, rows: { memories: Prisma.StoreMemoryCreateManyInput[]; audit: Prisma.AuditEntryCreateManyInput[]; alerts: Prisma.UrgentAlertCreateManyInput[] }) {
  await prisma.storeMemory.createMany({ data: rows.memories });
  await prisma.auditEntry.createMany({ data: rows.audit });
  await prisma.urgentAlert.createMany({ data: rows.alerts });
  await prisma.urgentAlertSettings.create({ data: { storeId, quietFromHour: 22, quietToHour: 9 } });
  await prisma.storeFeatureFlag.create({ data: { storeId, key: 'business-alerts', enabled: true } });
}
