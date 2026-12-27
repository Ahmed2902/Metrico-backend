import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { storeDate } from '../../lib/store-dates.js';
import { minorDigits } from '../costs/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { closingChecklist, closingFingerprint, MONTH_CLOSING_FLAG, type ClosedFigures } from './month-closing.js';
import { MonthClosingRepository } from './month-closing.repository.js';
import { monthSchema, profitAndLossService, type ProfitAndLossService } from './profit-and-loss.service.js';

export const monthClosingQuerySchema = z.object({ month: monthSchema });
export const closeMonthSchema = z.object({ month: monthSchema, fingerprint: z.string().regex(/^[0-9a-f]{32}$/), acceptMissing: z.boolean().default(false) }).strict();
export const reopenMonthSchema = z.object({ month: monthSchema, reason: z.string().trim().min(1).max(300) }).strict();

const figureOf = (figures: ClosedFigures, key: string) => {
  const line = figures.lines.find((l) => l.key === key);
  return { amount: line?.amount ?? null, state: line?.state ?? ('UNKNOWN' as const) };
};

/** Closing a finished month and opening it again (AHM-330, docs/MONTH_CLOSING.md). No order, cost or expense is touched. */
export class MonthClosingService {
  constructor(
    private readonly statement: Pick<ProfitAndLossService, 'live'> = profitAndLossService,
    private readonly repository: Pick<MonthClosingRepository, 'history' | 'shopifyReadAt' | 'close' | 'reopen'> = new MonthClosingRepository(),
    private readonly flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async requireEnabled(storeId: string) {
    if (!(await this.flags.isEnabledOrThrow(storeId, MONTH_CLOSING_FLAG))) throw new AppError('Closing a month is not switched on for this store', 404, 'MONTH_CLOSING_NOT_ENABLED');
  }

  /** The month worked out now, with what to look at before it is closed. */
  private async preview(storeId: string, month: string) {
    const live = await this.statement.live(storeId, { month });
    if (!live.complete) return { live, items: [], fingerprint: null };
    const readAt = await this.repository.shopifyReadAt(storeId);
    const items = closingChecklist({ month, to: live.range.to, lines: live.figures.lines, pending: live.figures.revenue.pending ?? null, shopifyReadThrough: readAt && storeDate(readAt, live.timezone) });
    return { live, items, fingerprint: closingFingerprint({ currency: live.currency, figures: live.figures, items, unit: 10 ** minorDigits(live.currency) }) };
  }

  /** Can the month be closed, what is missing, and every time it was closed or opened again. */
  async read(storeId: string, { month }: z.infer<typeof monthClosingQuerySchema>) {
    await this.requireEnabled(storeId);
    const rows = await this.repository.history(storeId, month);
    const history = rows.map((row) => ({
      version: row.version, currency: row.currencyCode, closedAt: row.closedAt.toISOString(), closedBy: row.closedBy, acceptedMissing: row.acceptedMissing,
      netSales: figureOf(row.figures, 'netSales'), netProfit: figureOf(row.figures, 'netProfit'),
      reopenedAt: row.reopenedAt?.toISOString() ?? null, reopenedBy: row.reopenedBy, reopenReason: row.reopenReason,
    }));
    // What changed since is said by the statement itself, so a closed month is not worked out here again.
    if (rows.some((row) => row.reopenedAt === null)) return { month, status: 'CLOSED' as const, checklist: null, needsAccept: false, fingerprint: null, netSales: null, netProfit: null, history };
    const { live, items, fingerprint } = await this.preview(storeId, month);
    if (!live.complete) return { month, status: 'NOT_OVER' as const, checklist: null, needsAccept: false, fingerprint: null, netSales: null, netProfit: null, history };
    return {
      month, status: 'OPEN' as const, checklist: items, needsAccept: items.some((item) => item.needsAccept), fingerprint,
      netSales: figureOf(live.figures, 'netSales'), netProfit: figureOf(live.figures, 'netProfit'), history,
    };
  }

  async close(storeId: string, userId: string | null, input: z.infer<typeof closeMonthSchema>) {
    await this.requireEnabled(storeId);
    const { live, items, fingerprint } = await this.preview(storeId, input.month);
    if (!live.complete) throw new AppError('This month is not over yet', 409, 'MONTH_NOT_OVER');
    // Only what the merchant looked at is closed.
    if (fingerprint !== input.fingerprint) throw new AppError('The figures of this month changed while you were looking. Check them and close it again.', 409, 'MONTH_FIGURES_CHANGED');
    const needsAccept = items.some((item) => item.needsAccept);
    if (needsAccept && !input.acceptMissing) throw new AppError('Something is still missing in this month. Fix it, or close the month anyway.', 409, 'MONTH_HAS_MISSING', { missing: items.filter((item) => item.needsAccept) });
    const closed = await this.repository.close({ storeId, month: input.month, currencyCode: live.currency, figures: live.figures, acceptedMissing: needsAccept, userId, closedAt: this.now() });
    if (!closed) throw new AppError('This month is closed already', 409, 'MONTH_ALREADY_CLOSED');
    return this.read(storeId, { month: input.month });
  }

  async reopen(storeId: string, userId: string | null, input: z.infer<typeof reopenMonthSchema>) {
    await this.requireEnabled(storeId);
    if (!(await this.repository.reopen(storeId, input.month, userId, input.reason, this.now()))) throw new AppError('This month is not closed', 409, 'MONTH_NOT_CLOSED');
    return this.read(storeId, { month: input.month });
  }
}

export const monthClosingService = new MonthClosingService();
