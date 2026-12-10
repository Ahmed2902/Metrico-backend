import { AppError } from '../../errors/app-error.js';
import { costService, courierFeeCheckService, paymentFeeService, shippingCostService } from '../costs/index.js';
import { courierModeService } from '../delivery/index.js';
import { regionService } from '../regions/index.js';
import { courierHealthService } from '../shipments/index.js';
import { syncHealthService } from '../sync-health/index.js';
import {
  AREAS,
  areaScores,
  capabilityItems,
  costItems,
  courierFeeItems,
  courierItems,
  fxItems,
  paymentFeeItems,
  regionItems,
  shippingItems,
  syncItems,
  type AreaState,
  type DqArea,
  type DqItem,
} from './data-quality.js';
import { DataQualityRepository } from './data-quality.repository.js';

type Attempt<T> = { ok: true; value: T } | { ok: false; reason: string };
async function attempt<T>(read: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'This source could not be read' };
  }
}

const SEVERITY_ORDER = { CRITICAL: 0, WARNING: 1, INFO: 2 } as const;

export class DataQualityService {
  constructor(
    private readonly repository: DataQualityRepository = new DataQualityRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Everything that makes this store's numbers less trustworthy, most serious first, with a score per area. */
  async read(storeId: string, days = 30) {
    const store = await this.repository.store(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const range = { days };

    const [coverage, fees, shipping, sync, fx, mode, regions] = await Promise.all([
      attempt(() => costService.coverage(storeId, range)),
      attempt(() => paymentFeeService.summary(storeId, range)),
      attempt(() => shippingCostService.summary(storeId, range)),
      attempt(() => syncHealthService.read(storeId)),
      attempt(() => this.repository.currenciesWithoutRate(storeId, store.currencyCode, this.now())),
      attempt(() => courierModeService.get(storeId)),
      attempt(() => regionService.summary(storeId, range)),
    ]);
    const health = mode.ok && mode.value === 'bosta' ? await attempt(() => courierHealthService.read(storeId)) : null;
    const feeCheck = mode.ok && mode.value === 'bosta' ? await attempt(() => courierFeeCheckService.read(storeId, { days })) : null;

    const items: DqItem[] = [];
    const states = Object.fromEntries(AREAS.map((a) => [a, { state: 'AVAILABLE' } as AreaState])) as Record<DqArea, AreaState>;
    const unavailable = (area: DqArea, a: Attempt<unknown> | null) => {
      if (a && !a.ok) states[area] = { state: 'UNAVAILABLE', reason: a.reason };
    };

    if (coverage.ok) items.push(...costItems(coverage.value));
    unavailable('COSTS', coverage);
    if (fees.ok) items.push(...paymentFeeItems(fees.value.dataQuality));
    unavailable('PAYMENT_FEES', fees);
    if (shipping.ok) items.push(...shippingItems(shipping.value.dataQuality));
    unavailable('SHIPPING', shipping);
    if (sync.ok) {
      items.push(...syncItems(sync.value.integrations));
      items.push(...capabilityItems(sync.value.integrations.map((i) => i.provider)));
    }
    unavailable('SYNC', sync);
    unavailable('ADVERTISING', sync);
    if (fx.ok) items.push(...fxItems(fx.value, store.currencyCode));
    unavailable('FX', fx);
    if (mode.ok) {
      const healthItems = health && health.ok && health.value.courierConnected ? health.value : null;
      items.push(...courierItems(mode.value, healthItems));
      if (feeCheck && feeCheck.ok) items.push(...courierFeeItems(feeCheck.value));
      if (health && !health.ok) states.DELIVERY = { state: 'UNAVAILABLE', reason: health.reason };
    } else unavailable('DELIVERY', mode);
    if (regions.ok) items.push(...regionItems(regions.value));
    unavailable('REGIONS', regions);

    items.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.area.localeCompare(b.area) || a.code.localeCompare(b.code));
    const { areas, overall } = areaScores(items, states);
    return {
      range: { days },
      courierMode: mode.ok ? mode.value : null,
      overallScore: overall,
      areas,
      items,
      counts: { critical: items.filter((i) => i.severity === 'CRITICAL').length, warning: items.filter((i) => i.severity === 'WARNING').length, info: items.filter((i) => i.severity === 'INFO').length },
    };
  }
}

export const dataQualityService = new DataQualityService();
