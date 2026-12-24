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
  payments: ReadonlyArray<Pick<StoredPayment, 'dueDate' | 'amount' | 'paidDate'>>;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (date: string) => `${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
/** The form the app shows: "EGP 1,512.80". */
const amountText = (value: number, currency: string) => `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

interface Part {
  amount: number;
  /** The oldest date in the part. */
  first: string;
  dates: number;
}

function partOf(payments: ReadonlyArray<{ dueDate: string | null; amount: number }>): Part | null {
  if (payments.length === 0) return null;
  const dates = [...new Set(payments.map((p) => p.dueDate!))].sort();
  return { amount: roundMoney(payments.reduce((sum, p) => sum + p.amount, 0)), first: dates[0]!, dates: dates.length };
}

const lateText = (part: Part) => (part.dates > 1 ? `the oldest was due ${dayText(part.first)}` : `was due ${dayText(part.first)}`);
const upcomingText = (part: Part, today: string) => `${part.dates > 1 ? 'the first ' : ''}due ${part.first === today ? 'today' : dayText(part.first)}`;

/** What to do, with late and upcoming money kept apart: only the late part was due on the late date. */
function actionText(late: Part | null, upcoming: Part | null, supplier: string, currency: string, today: string): string {
  if (late === null) return `Set aside ${amountText(upcoming!.amount, currency)} for ${supplier}, ${upcomingText(upcoming!, today)}.`;
  const pay = `Pay ${supplier} ${amountText(late.amount, currency)} now (${lateText(late)})`;
  return upcoming === null ? `${pay}.` : `${pay} and set aside ${amountText(upcoming.amount, currency)}, ${upcomingText(upcoming, today)}.`;
}

export function purchasePaymentDrafts(purchases: readonly PurchaseToPay[], today: string): RecommendationDraft[] {
  const until = addDateDays(today, PAYMENT_DUE_DAYS);
  const urgentUntil = addDateDays(today, PAYMENT_URGENT_DAYS);
  const found = purchases
    .filter((p) => p.status === 'ORDERED' || p.status === 'RECEIVED')
    .flatMap((purchase) => {
      const due = purchase.payments.filter((p) => p.paidDate === null && p.amount > 0 && p.dueDate !== null && p.dueDate <= until);
      const all = partOf(due);
      if (all === null) return [];
      return [{ purchase, all, payments: due.length, late: partOf(due.filter((p) => p.dueDate! < today)), upcoming: partOf(due.filter((p) => p.dueDate! >= today)) }];
    })
    .sort((a, b) => a.all.first.localeCompare(b.all.first) || b.all.amount - a.all.amount || a.purchase.id.localeCompare(b.purchase.id));
  const more = Math.max(0, found.length - MAX_PAYMENT_FINDINGS);
  return found.slice(0, MAX_PAYMENT_FINDINGS).map(({ purchase, all, payments, late, upcoming }, index): RecommendationDraft => {
    const { amount } = all;
    const currency = purchase.currencyCode;
    const urgent = all.first <= urgentUntil;
    const supplier = purchase.supplierName ?? 'your supplier';
    const parts = [late && `${amountText(late.amount, currency)} is late (${lateText(late)})`, upcoming && `${amountText(upcoming.amount, currency)} is ${upcomingText(upcoming, today)}`].filter((x) => x !== null).join(' and ');
    const others = index === MAX_PAYMENT_FINDINGS - 1 && more > 0 ? ` ${more === 1 ? 'One more purchase has' : `${more} more purchases have`} a payment late or due within ${PAYMENT_DUE_DAYS} days.` : '';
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
      title: late ? `A payment to ${supplier} is late` : `A payment to ${supplier} is due soon`,
      summary: `For the purchase ordered on ${dayText(purchase.orderDate)} from ${supplier}, ${parts}.${others}`,
      suggestedAction: `${actionText(late, upcoming, supplier, currency, today)} Mark ${payments === 1 ? 'it' : 'each payment as'} paid on the purchase once it is done.`,
      decision: {
        action: 'HOLD',
        target: { type: 'PURCHASE', id: purchase.id, name: supplier },
        moneyAtStake: moneyRange({
          low: amount,
          expected: amount,
          high: amount,
          currency,
          horizonDays: PAYMENT_DUE_DAYS,
          partial: false,
          basis: `${late && upcoming ? `${amountText(late.amount, currency)} that is late plus ${amountText(upcoming.amount, currency)} due within ${PAYMENT_DUE_DAYS} days` : late ? 'The unpaid payments on this purchase that are late' : `The unpaid payments on this purchase due within ${PAYMENT_DUE_DAYS} days`}. It is cash to pay for stock, not a loss.`,
        }),
        because: [{ domain: 'STOCK', summary: `Stock already ${purchase.status === 'RECEIVED' ? 'received' : 'ordered'} from ${supplier}: ${parts}.`, evidenceKeys: [...(late ? ['amountLate', 'lateSince'] : []), ...(upcoming ? ['amountUpcoming', 'nextDueDate'] : [])] }],
        blockedBy: [],
        reviewAfterDays: PAYMENT_DUE_DAYS,
      },
      impactScore: 0.5,
      confidenceScore: 0.95,
      urgencyScore: late ? 0.95 : urgent ? 0.85 : 0.6,
      evidenceQuality: 'HIGH',
      attributionPrecision: 'STORE',
      limitations: [],
      observationStart: new Date(`${purchase.orderDate}T00:00:00.000Z`),
      observationEnd: new Date(`${today}T23:59:59.999Z`),
      comparisonStart: null,
      comparisonEnd: null,
      evidence: {
        source: 'STOCK_PURCHASES',
        currency,
        amountDue: amount,
        ...(late ? { amountLate: late.amount, lateSince: late.first } : {}),
        ...(upcoming ? { amountUpcoming: upcoming.amount, nextDueDate: upcoming.first } : {}),
        paymentsDue: payments,
        purchaseStatus: purchase.status,
      },
    };
  });
}
