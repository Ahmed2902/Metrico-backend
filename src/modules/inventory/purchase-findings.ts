/**
 * purchase_payment_due: a supplier payment is due within a week, or its date has passed. Pure: purchases go in, drafts come out.
 *
 * Only ordered and received purchases count. A planned one is not owed yet, and a cancelled one never is. The amount is cash
 * to set aside, not a loss, and the wording says so. One finding per purchase, the most urgent first.
 */
import { addDateDays } from '../../lib/store-dates.js';
import { moneyRange, type RecommendationDraft } from '../intelligence/index.js';
import { roundMoney, type PurchaseStatus, type StoredPayment } from './purchase.model.js';

export const PURCHASE_RULE_VERSION = '1';
/** A payment due this many days ahead, or fewer, is raised. */
export const PAYMENT_DUE_DAYS = 7;
/** This close, or late, it is HIGH. */
export const PAYMENT_URGENT_DAYS = 2;
export const MAX_PAYMENT_FINDINGS = 5;

export interface PurchaseToPay {
  id: string;
  supplierName: string | null;
  status: PurchaseStatus;
  orderDate: string;
  currencyCode: string;
  payments: ReadonlyArray<Pick<StoredPayment, 'label' | 'dueDate' | 'amount' | 'paidDate'>>;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (date: string) => `${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
const amountText = (value: number, currency: string) => `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${currency}`;

export function purchasePaymentDrafts(purchases: readonly PurchaseToPay[], today: string): RecommendationDraft[] {
  const until = addDateDays(today, PAYMENT_DUE_DAYS);
  const urgentUntil = addDateDays(today, PAYMENT_URGENT_DAYS);
  return purchases
    .filter((p) => p.status === 'ORDERED' || p.status === 'RECEIVED')
    .flatMap((purchase) => {
      const due = purchase.payments.filter((p) => p.paidDate === null && p.amount > 0 && p.dueDate !== null && p.dueDate <= until);
      if (due.length === 0) return [];
      return [{ purchase, amount: roundMoney(due.reduce((sum, p) => sum + p.amount, 0)), first: due.map((p) => p.dueDate!).sort()[0]!, payments: due.length }];
    })
    .sort((a, b) => a.first.localeCompare(b.first) || b.amount - a.amount || a.purchase.id.localeCompare(b.purchase.id))
    .slice(0, MAX_PAYMENT_FINDINGS)
    .map(({ purchase, amount, first, payments }): RecommendationDraft => {
      const overdue = first < today;
      const urgent = first <= urgentUntil;
      const supplier = purchase.supplierName ?? 'your supplier';
      const money = amountText(amount, purchase.currencyCode);
      const when = overdue ? `was due ${dayText(first)}` : first === today ? 'is due today' : `is due ${dayText(first)}`;
      const count = payments > 1 ? ` in ${payments} payments, the first of which ${when}` : `, which ${when}`;
      return {
        ruleId: 'purchase_payment_due',
        ruleVersion: PURCHASE_RULE_VERSION,
        category: 'COMMERCE_HEALTH',
        severity: urgent ? 'HIGH' : 'MEDIUM',
        entityType: 'STORE',
        entityId: null,
        // Keeps the findings of two purchases apart: there is no purchase entity type.
        externalEntityId: purchase.id,
        entityName: supplier,
        title: overdue ? `A payment to ${supplier} is late` : `A payment to ${supplier} is due soon`,
        summary: `You owe ${supplier} ${money}${count}, for the purchase ordered on ${dayText(purchase.orderDate)}.`,
        suggestedAction: `${overdue ? 'Pay' : 'Set aside'} ${money} for ${supplier}${overdue ? ` (${when})` : first === today ? ', due today' : `, due ${dayText(first)}`}. Mark it paid on the purchase once it is done.`,
        decision: {
          action: 'HOLD',
          target: { type: 'PURCHASE', id: purchase.id, name: supplier },
          moneyAtStake: moneyRange({
            low: amount,
            expected: amount,
            high: amount,
            currency: purchase.currencyCode,
            horizonDays: PAYMENT_DUE_DAYS,
            partial: false,
            basis: `The unpaid payments on this purchase that are late or due within ${PAYMENT_DUE_DAYS} days. It is cash to pay for stock, not a loss.`,
          }),
          because: [{ domain: 'STOCK', summary: `${money} for stock already ${purchase.status === 'RECEIVED' ? 'received' : 'ordered'} from ${supplier} ${when}.`, evidenceKeys: ['amountDue', 'dueDate'] }],
          blockedBy: [],
          reviewAfterDays: PAYMENT_DUE_DAYS,
        },
        impactScore: 0.5,
        confidenceScore: 0.95,
        urgencyScore: overdue ? 0.95 : urgent ? 0.85 : 0.6,
        evidenceQuality: 'HIGH',
        attributionPrecision: 'STORE',
        limitations: [],
        observationStart: new Date(`${purchase.orderDate}T00:00:00.000Z`),
        observationEnd: new Date(`${today}T23:59:59.999Z`),
        comparisonStart: null,
        comparisonEnd: null,
        evidence: { source: 'STOCK_PURCHASES', currency: purchase.currencyCode, amountDue: amount, dueDate: first, paymentsDue: payments, purchaseStatus: purchase.status },
      };
    });
}
