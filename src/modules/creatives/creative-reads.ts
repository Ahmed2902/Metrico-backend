/**
 * Loads the per-creative reads (AHM-259) for the creative rules and the Creative screen: four store-local weeks ending
 * yesterday, the creatives that spent the most, one read each. Read-only.
 */
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { breakEvenService, type BreakEvenService } from '../ads/index.js';
import { unifiedAdvertisingScopeService, type UnifiedAdvertisingScopeService } from '../advertising/index.js';
import { aggregateAdFacts, type AnalysisProvider } from './creative-analysis.js';
import { buildCreativeReads, CREATIVE_WEEKS, type CreativeReadInput, type CreativeReadModel } from './creative-read-model.js';
import { CreativesRepository } from './creatives.repository.js';

const MAX_CREATIVES = 60;
const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
const dayEnd = (date: string) => new Date(`${date}T23:59:59.999Z`);

export interface CreativeReadsDeps {
  repository: Pick<CreativesRepository, 'storeSettings' | 'creativeDayRows' | 'creativeDetails' | 'adExternalIds'>;
  scope: Pick<UnifiedAdvertisingScopeService, 'resolve'>;
  breakEven: Pick<BreakEvenService, 'adProducts' | 'creditedOrdersByAd'>;
}

export interface CreativeReadsWindow {
  from: string;
  to: string;
  timezone: string;
  currentStart: Date;
  currentEnd: Date;
  comparisonStart: Date;
  comparisonEnd: Date;
  weekStarts: string[];
}

export interface CreativeReadsResult {
  window: CreativeReadsWindow;
  reads: CreativeReadModel[];
  /** Where the store's creatives could not be read, in words. Null when they could. */
  blocked: string | null;
}

export async function loadCreativeReads(storeId: string, now: Date, deps: Partial<CreativeReadsDeps> = {}): Promise<CreativeReadsResult | null> {
  const repository = deps.repository ?? new CreativesRepository();
  const scope = deps.scope ?? unifiedAdvertisingScopeService;
  const breakEven = deps.breakEven ?? breakEvenService;
  const store = await repository.storeSettings(storeId);
  if (!store) return null;

  // Complete days only: the window ends yesterday, so the current week and the three before it are whole.
  const end = addDateDays(storeDate(now, store.ianaTimezone), -1);
  const weekStarts = Array.from({ length: CREATIVE_WEEKS }, (_, i) => addDateDays(end, -(7 * (CREATIVE_WEEKS - i) - 1)));
  const from = weekStarts[0]!;
  const window: CreativeReadsWindow = {
    from,
    to: end,
    timezone: store.ianaTimezone,
    currentStart: day(weekStarts[CREATIVE_WEEKS - 1]!),
    currentEnd: dayEnd(end),
    comparisonStart: day(weekStarts[CREATIVE_WEEKS - 2]!),
    comparisonEnd: dayEnd(addDateDays(weekStarts[CREATIVE_WEEKS - 1]!, -1)),
    weekStarts,
  };

  let accounts;
  try {
    accounts = (await scope.resolve({ storeId, provider: 'ALL' })).accounts;
  } catch {
    // A plan that needs an ad channel chosen first: nothing to read yet, and nothing to guess.
    return { window, reads: [], blocked: 'ADVERTISING_BLOCKED' };
  }
  if (accounts.length === 0) return { window, reads: [], blocked: null };

  const rows = await repository.creativeDayRows({ accountIds: accounts.map((a) => a.id), from: day(from), to: day(end), limit: MAX_CREATIVES });
  if (rows.length === 0) return { window, reads: [], blocked: null };

  const creativeIds = [...new Set(rows.map((r) => r.creativeId))];
  const adIds = [...new Set(rows.map((r) => r.adId))];
  const campaignIds = [...new Set(rows.map((r) => r.campaignId))];
  const currentFrom = weekStarts[CREATIVE_WEEKS - 1]!;
  const [details, products, externalIds, credited] = await Promise.all([
    repository.creativeDetails(creativeIds),
    breakEven.adProducts(storeId, campaignIds, { from: currentFrom, to: end }),
    repository.adExternalIds(adIds),
    breakEven.creditedOrdersByAd(storeId, { from: currentFrom, to: end }),
  ]);

  const weekOfDate = (date: string) => {
    for (let i = CREATIVE_WEEKS - 1; i >= 0; i--) if (date >= weekStarts[i]!) return i;
    return 0;
  };
  const byCreative = new Map<string, typeof rows>();
  for (const row of rows) byCreative.set(row.creativeId, [...(byCreative.get(row.creativeId) ?? []), row]);

  const inputs: CreativeReadInput[] = [];
  for (const [creativeId, creativeRows] of byCreative) {
    const first = creativeRows[0]!;
    const provider = first.provider as AnalysisProvider;
    const detail = details.get(creativeId);
    const weeks = Array.from({ length: CREATIVE_WEEKS }, (_, i) => aggregateAdFacts(provider, creativeRows.filter((r) => weekOfDate(r.date) === i)));
    const ads = [...new Set(creativeRows.map((r) => r.adId))];
    const productIds = [...new Set(ads.flatMap((id) => products.get(id) ?? []))];
    const firstSpend = creativeRows.filter((r) => r.spend > 0).map((r) => r.date).sort()[0] ?? null;
    const createdFrom = detail?.createdAt ? storeDate(detail.createdAt, store.ianaTimezone) : null;
    const born = createdFrom ?? firstSpend;
    const ageDays = born === null ? null : Math.max(0, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${born}T00:00:00Z`)) / 86_400_000));
    inputs.push({
      creativeId,
      provider,
      name: detail?.name ?? null,
      title: detail?.title ?? null,
      thumbnailUrl: detail?.thumbnailUrl ?? null,
      imageUrl: detail?.imageUrl ?? null,
      hasVideo: detail?.hasVideo ?? false,
      videoLengthSeconds: detail?.videoLengthSeconds ?? null,
      // Without a platform creation date the first day it spent is a floor, so the age is only used when that is the best known.
      ageDays: createdFrom === null && firstSpend === from ? null : ageDays,
      productId: productIds.length === 1 ? productIds[0]! : null,
      objective: first.objective,
      adIds: ads,
      campaignIds: [...new Set(creativeRows.map((r) => r.campaignId))],
      currency: first.currency,
      // Orders the Metrico pixel credits to these ads. Null (not 0) where the pixel credited no paid order at all in the week.
      creditedOrders: credited === null ? null : ads.reduce((sum, id) => sum + (credited.get(`${provider}:${externalIds.get(id) ?? ''}`) ?? 0), 0),
      weekStarts,
      weeks,
    });
  }
  return { window, reads: buildCreativeReads(inputs), blocked: null };
}
