/**
 * expense_payment_late: payments the merchant marks by hand are past their day and not marked paid (AHM-324). Pure: the late
 * payments go in, at most one draft comes out. Findings also reach the connected AI, so no single expense is named.
 */
import { moneyRange, type RecommendationDraft } from '../intelligence/index.js';

export const EXPENSE_RULE_VERSION = '1';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (date: string) => `${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
const amountText = (value: number, currency: string) => `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function expensePaymentDrafts(late: ReadonlyArray<{ date: string; amount: number | null }>, currency: string, today: string): RecommendationDraft[] {
  if (late.length === 0) return [];
  const known = late.filter((p) => p.amount !== null);
  const unknown = late.length - known.length;
  const amount = Math.round(known.reduce((sum, p) => sum + p.amount!, 0) * 1000) / 1000;
  const oldest = late.map((p) => p.date).sort()[0]!;
  const one = late.length === 1;
  const total = known.length === 0 ? 'the amount is not known' : `${amountText(amount, currency)}${unknown > 0 ? ' and more that could not be converted' : ''}`;
  const days = Math.round((Date.parse(today) - Date.parse(oldest)) / 86_400_000);
  return [
    {
      ruleId: 'expense_payment_late',
      ruleVersion: EXPENSE_RULE_VERSION,
      category: 'COMMERCE_HEALTH',
      severity: 'HIGH',
      entityType: 'STORE',
      entityId: null,
      externalEntityId: null,
      title: one ? 'A payment of an expense is late' : `${late.length} payments of expenses are late`,
      summary: `${one ? 'One payment is' : `${late.length} payments are`} past ${one ? 'its' : 'their'} day and not marked paid: ${total}. ${one ? 'It' : 'The oldest'} was due on ${dayText(oldest)}.`,
      suggestedAction: `Pay ${one ? 'it' : 'them'}, or mark ${one ? 'it' : 'them'} paid with the day and the real amount if ${one ? 'it is' : 'they are'} paid already.`,
      decision: {
        action: 'HOLD',
        target: { type: 'EXPENSE_PAYMENTS', id: null, name: 'Expense payments' },
        moneyAtStake: known.length === 0 ? null : moneyRange({ low: amount, expected: amount, high: amount, currency, horizonDays: 7, partial: unknown > 0, basis: 'Payments of expenses that are past their day. It is cash to pay, not a loss.' }),
        because: [{ domain: 'MARGIN', summary: `${one ? 'One payment is' : `${late.length} payments are`} late, the oldest by ${days === 1 ? '1 day' : `${days} days`}.`, evidenceKeys: ['paymentsLate', 'lateSince'] }],
        blockedBy: [],
        reviewAfterDays: 7,
      },
      impactScore: 0.5,
      confidenceScore: 0.95,
      urgencyScore: 0.9,
      evidenceQuality: 'HIGH',
      attributionPrecision: 'STORE',
      limitations: unknown > 0 ? [{ code: 'AMOUNT_NOT_CONVERTED', message: `${unknown === 1 ? 'One payment has' : `${unknown} payments have`} no exchange rate to ${currency}.` }] : [],
      observationStart: new Date(`${oldest}T00:00:00.000Z`),
      observationEnd: new Date(`${today}T23:59:59.999Z`),
      comparisonStart: null,
      comparisonEnd: null,
      evidence: { source: 'EXPENSES', currency, paymentsLate: late.length, lateSince: oldest, ...(known.length > 0 ? { amountLate: amount } : {}), ...(unknown > 0 ? { paymentsNotConverted: unknown } : {}) },
    },
  ];
}
