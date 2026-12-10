import { AppError } from '../../errors/app-error.js';
import { EGYPT_GOVERNORATES } from '../regions/index.js';
import { rateCardAt, type RateSet } from './courier-rate-card.js';
import type { CourierRateCardInput } from './courier-rate-card.schema.js';
import { CourierRateCardRepository } from './courier-rate-card.repository.js';

const REGION_NAMES = new Map(EGYPT_GOVERNORATES.map((g) => [`EG-${g.code}`, g.name]));
const rates = (v: { deliveryFee?: number | undefined; returnFee?: number | undefined; codFlat?: number | undefined; codPercent?: number | undefined }): RateSet => ({
  deliveryFee: v.deliveryFee ?? null,
  returnFee: v.returnFee ?? null,
  codFlat: v.codFlat ?? null,
  codPercent: v.codPercent ?? null,
});

/**
 * The merchant's expected courier fees (AHM-275), versioned like the shipping source: a change closes the card in force
 * and starts the next, so a parcel is always checked against the card that applied when it was created.
 */
export class CourierRateCardService {
  constructor(
    private readonly repository: CourierRateCardRepository = new CourierRateCardRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  async get(storeId: string) {
    await this.store(storeId);
    const [cards, courierConnected] = await Promise.all([this.repository.cards(storeId), this.repository.hasActiveCourier(storeId)]);
    const current = rateCardAt(cards, this.now());
    return {
      configured: cards.length > 0,
      needsRateCard: current === null,
      courierConnected,
      note: courierConnected
        ? current
          ? 'Parcels are checked against this card. A charge above it is flagged.'
          : 'Add the fees you expect the courier to charge, and Metrico will flag any charge above them.'
        : 'Connect a courier first. Fees are checked only against a courier’s own charges.',
      current,
      history: [...cards].reverse(),
      verification: { state: 'UNVERIFIED' as const, label: 'Built, mocked', note: 'The check is built against mocked Bosta fees until the Bosta fee fields are verified on a live account (AHM-204).' },
    };
  }

  /** Starts a new card from `effectiveFrom` (default now). The card before it is closed at that moment, not edited. */
  async set(storeId: string, userId: string | null, input: CourierRateCardInput) {
    const store = await this.store(storeId);
    for (const region of input.regions ?? [])
      if (!REGION_NAMES.has(region.regionKey)) throw new AppError(`Unknown region ${region.regionKey}`, 400, 'RATE_CARD_UNKNOWN_REGION');
    const effectiveFrom = input.effectiveFrom ?? this.now();
    const cards = await this.repository.cards(storeId);
    const latest = cards[cards.length - 1];
    if (latest && effectiveFrom.getTime() <= latest.effectiveFrom.getTime())
      throw new AppError('A new rate card must start after the current one started', 409, 'RATE_CARD_VERSION_ORDER');
    const close = latest && (latest.effectiveUntil === null || latest.effectiveUntil.getTime() > effectiveFrom.getTime()) ? latest.id : null;
    await this.repository.append(
      storeId,
      {
        currencyCode: input.currencyCode ?? store.currencyCode,
        defaults: rates(input),
        regions: (input.regions ?? []).map((r) => ({ regionKey: r.regionKey, ...rates(r) })),
        effectiveFrom,
        createdByUserId: userId,
      },
      close,
    );
    return this.get(storeId);
  }
}

export const courierRateCardService = new CourierRateCardService();
