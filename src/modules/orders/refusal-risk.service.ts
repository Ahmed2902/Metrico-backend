import { AppError } from '../../errors/app-error.js';
import { REFUSAL_RISK_CONFIG, refusalRisk } from './refusal-risk.js';
import { RefusalRiskRepository } from './refusal-risk.repository.js';

/** New cash-on-delivery orders from buyers who refused before (AHM-302). Read-only; the merchant decides what to do. Not offered to AI tools. */
export class RefusalRiskService {
  constructor(
    private readonly repository: Pick<RefusalRiskRepository, 'store' | 'openCodOrders' | 'history'> = new RefusalRiskRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string) {
    const store = await this.repository.store(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const base = { historyDays: REFUSAL_RISK_CONFIG.historyDays, openCodOrders: null, buyerUnknown: null, truncated: false, orders: [] };
    if (!store.courierConnected) return { ...base, state: 'NEEDS_COURIER' as const, note: 'Connect a courier. Only the courier knows which parcels were refused.' };
    const { orders: open, truncated } = await this.repository.openCodOrders(storeId);
    const buyers = [...new Set(open.flatMap((o) => o.buyer ?? []))];
    const counts = { openCodOrders: open.length, buyerUnknown: open.filter((o) => !o.buyer).length, truncated };
    if (open.length > 0 && buyers.length === 0) {
      return { ...base, ...counts, state: 'UNKNOWN' as const, note: 'None of these orders has a customer Metrico can match, so earlier refusals are not known. They are guest orders, or customer sync is off.' };
    }
    const past = await this.repository.history(storeId, buyers, new Date(this.now().getTime() - REFUSAL_RISK_CONFIG.historyDays * 86_400_000));
    return {
      ...base,
      ...counts,
      state: 'AVAILABLE' as const,
      note: 'From this store’s own courier history. Parcels that came back because of the courier or a store mistake are not counted. An order without a badge is not a promise that it will be accepted.',
      orders: refusalRisk(open, past),
    };
  }
}
export const refusalRiskService = new RefusalRiskService();
