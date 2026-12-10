import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { checkCourierFees, FEE_TOLERANCE, summariseFeeFlags, type FeeFlag } from './courier-fee-check.js';
import { FEE_CHECK_LIMIT, CourierFeeCheckRepository } from './courier-fee-check.repository.js';
import { CourierRateCardRepository } from './courier-rate-card.repository.js';
import type { CourierOverchargesQuery } from './courier-rate-card.schema.js';

/**
 * Courier charges above the merchant's expected rates (AHM-275), read from the stored shipments and the rate card in
 * force when each parcel was created. Nothing is written: a flag is worked out on every read, so it disappears as soon as
 * the card or the courier's fee changes. The same read feeds Data quality, the Advisor finding and the MCP tool.
 */
export class CourierFeeCheckService {
  constructor(
    private readonly shipments: Pick<CourierFeeCheckRepository, 'shipments'> = new CourierFeeCheckRepository(),
    private readonly cards: Pick<CourierRateCardRepository, 'storeInfo' | 'hasActiveCourier' | 'cards'> = new CourierRateCardRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, query: Pick<CourierOverchargesQuery, 'days'> & Partial<Pick<CourierOverchargesQuery, 'from' | 'to'>>) {
    const store = await this.cards.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = query.from ?? addDateDays(today, -(query.days - 1));
    const to = query.to ?? today;
    const range = { from, to, timezone: store.ianaTimezone };
    const verification = { state: 'UNVERIFIED' as const, label: 'Built, mocked', note: 'Built against mocked Bosta fees until the Bosta fee fields are verified on a live account (AHM-204).' };
    const base = { range, tolerance: FEE_TOLERANCE, verification };

    const [cards, courierConnected] = await Promise.all([this.cards.cards(storeId), this.cards.hasActiveCourier(storeId)]);
    if (!courierConnected)
      return { ...base, state: 'NO_COURIER' as const, courierConnected, needsRateCard: false, flags: [] as FeeFlag[], totals: summariseFeeFlags([]), note: 'Connect a courier to check its fees.' };
    if (cards.length === 0)
      return { ...base, state: 'NO_RATE_CARD' as const, courierConnected, needsRateCard: true, flags: [] as FeeFlag[], totals: summariseFeeFlags([]), note: 'Add the fees you expect the courier to charge, and Metrico will flag any charge above them.' };

    const window = dateWindow(from, to, store.ianaTimezone);
    const rows = await this.shipments.shipments(storeId, window.instantFrom, window.instantTo);
    const { flags, coverage } = checkCourierFees(rows, cards);
    return {
      ...base,
      state: 'CHECKED' as const,
      courierConnected,
      needsRateCard: false,
      flags,
      totals: summariseFeeFlags(flags),
      coverage: { shipmentsRead: rows.length, ...coverage, truncated: rows.length >= FEE_CHECK_LIMIT },
      note:
        coverage.checked === 0
          ? 'No parcel in this window had both a courier fee and a matching rate, so nothing was compared.'
          : 'Only a charge above the expected fee is flagged. A fee the courier did not report, or a rate not on the card, is not compared.',
    };
  }
}

export const courierFeeCheckService = new CourierFeeCheckService();
