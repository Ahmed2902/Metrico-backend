import { describe, expect, it } from 'vitest';

import { MAX_PAYMENT_FINDINGS, purchasePaymentDrafts, type PurchaseToPay } from '../../../src/modules/inventory/purchase-findings.js';
import { createPurchaseFindingSource } from '../../../src/modules/inventory/purchase-findings.source.js';

const today = '2026-12-24';
const pay = (dueDate: string | null, amount = 5000, paidDate: string | null = null) => ({ label: 'BALANCE' as const, dueDate, amount, paidDate });
const purchase = (payments: PurchaseToPay['payments'], over: Partial<PurchaseToPay> = {}): PurchaseToPay => ({ id: 'p1', supplierName: 'Nile Textiles', status: 'ORDERED', orderDate: '2026-12-01', currencyCode: 'EGP', payments, ...over });

describe('purchase_payment_due', () => {
  it('names the supplier, the amount and the date, and says it is not a loss', () => {
    const [draft] = purchasePaymentDrafts([purchase([pay('2026-12-28')])], today);
    expect(draft).toMatchObject({ ruleId: 'purchase_payment_due', severity: 'MEDIUM', externalEntityId: 'p1', evidence: { amountDue: 5000, dueDate: '2026-12-28', currency: 'EGP' } });
    expect(draft!.suggestedAction).toBe('Set aside 5,000 EGP for Nile Textiles, due 28 Dec. Mark it paid on the purchase once it is done.');
    expect(draft!.decision).toMatchObject({ action: 'HOLD', target: { type: 'PURCHASE', id: 'p1' }, moneyAtStake: { expected: 5000, currency: 'EGP' } });
    expect(draft!.decision!.moneyAtStake!.basis).toMatch(/not a loss/);
  });

  it('is high when it is close or late, and adds up the payments of one purchase', () => {
    const [close] = purchasePaymentDrafts([purchase([pay('2026-12-26')])], today);
    expect(close!.severity).toBe('HIGH');
    const [late] = purchasePaymentDrafts([purchase([pay('2026-12-20', 100), pay('2026-12-30', 50)], { status: 'RECEIVED' })], today);
    expect(late).toMatchObject({ severity: 'HIGH', evidence: { amountDue: 150, paymentsDue: 2 } });
    expect(late!.suggestedAction).toMatch(/^Pay 150 EGP for Nile Textiles \(was due 20 Dec\)/);
  });

  it('stays quiet for a plan, a cancelled purchase, a paid, undated, empty or later payment', () => {
    const quiet = [purchase([pay('2026-12-25')], { status: 'PLANNED' }), purchase([pay('2026-12-25')], { status: 'CANCELLED' }), purchase([pay('2026-12-25', 5, '2026-12-24'), pay(null), pay('2026-12-25', 0), pay('2027-01-01')])];
    expect(purchasePaymentDrafts(quiet, today)).toEqual([]);
  });

  it('raises the most urgent few, one per purchase', () => {
    const many = Array.from({ length: 8 }, (_, i) => purchase([pay(`2026-12-${31 - i}`)], { id: `p${i}` }));
    const drafts = purchasePaymentDrafts(many, today);
    expect(drafts).toHaveLength(MAX_PAYMENT_FINDINGS);
    expect(drafts[0]!.externalEntityId).toBe('p7');
  });

  it('reads the store’s own day', async () => {
    const source = createPurchaseFindingSource({ storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), outstanding: async () => [purchase([pay('2027-01-01')])] as never });
    expect(await source('s1', new Date('2026-12-24T12:00:00Z'))).toEqual([]);
    expect(await source('s1', new Date('2026-12-24T23:00:00Z'))).toHaveLength(1); // already 25 December in Cairo
  });
});
