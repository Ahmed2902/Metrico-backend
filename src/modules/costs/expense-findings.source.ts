import type { FindingDraftSource } from '../intelligence/index.js';
import { expensePaymentDrafts } from './expense-findings.js';
import { expenseReadService, type ExpenseReadService } from './expense-read.service.js';

/** Late payments of expenses. Nothing while they are switched off. A failed read throws, so the last good finding stays. */
export function createExpenseFindingSource(reader: Pick<ExpenseReadService, 'late'> = expenseReadService): FindingDraftSource {
  return async (storeId, now) => {
    const read = await reader.late(storeId, now);
    return read === null ? [] : expensePaymentDrafts(read.payments, read.currency, read.today);
  };
}
export const expenseFindingSource = createExpenseFindingSource();
