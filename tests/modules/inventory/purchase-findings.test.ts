import { describe, expect, it, vi } from 'vitest';

import { MAX_PAYMENT_FINDINGS, purchasePaymentDrafts, type PurchaseToPay } from '../../../src/modules/inventory/purchase-findings.js';
import { createPurchaseFindingSource } from '../../../src/modules/inventory/purchase-findings.source.js';

const today = '2026-12-24';
const pay = (dueDate: string | null, amount = 5000, paidDate: string | null = null) => ({ dueDate, amount, paidDate });
const purchase = (payments: PurchaseToPay['payments'], over: Partial<PurchaseToPay> = {}): PurchaseToPay => ({ id: 'p1', supplierName: 'Nile Textiles', status: 'ORDERED', orderDate: '2026-12-01', currencyCode: 'EGP', payments, ...over });

describe('purchase_payment_due', () => {
  it('names the supplier, the amount and the date, and says it is not a loss', () => {
    const [draft] = purchasePaymentDrafts([purchase([pay('2026-12-28')])], today);
    expect(draft).toMatchObject({ ruleId: 'purchase_payment_due', severity: 'MEDIUM', externalEntityId: 'p1', evidence: { amountDue: 5000, amountUpcoming: 5000, nextDueDate: '2026-12-28', currency: 'EGP' } });
    expect(draft!.suggestedAction).toBe('Set aside EGP 5,000.00 for Nile Textiles, due 28 Dec. Mark it paid on the purchase once it is done.');
    expect(draft!.decision).toMatchObject({ action: 'HOLD', target: { type: 'PURCHASE', id: 'p1' }, moneyAtStake: { expected: 5000, currency: 'EGP' } });
    expect(draft!.decision!.moneyAtStake!.basis).toMatch(/not a loss/);
  });

  it('is high when it is close or late, and keeps late money apart from what is still to come', () => {
    const [close] = purchasePaymentDrafts([purchase([pay('2026-12-26')])], today);
    expect(close!.severity).toBe('HIGH');
    const [late] = purchasePaymentDrafts([purchase([pay('2026-12-20', 100), pay('2026-12-30', 50)], { status: 'RECEIVED' })], today);
    expect(late).toMatchObject({ severity: 'HIGH', evidence: { amountDue: 150, amountLate: 100, lateSince: '2026-12-20', amountUpcoming: 50, nextDueDate: '2026-12-30', paymentsDue: 2 } });
    expect(late!.suggestedAction).toBe('Pay Nile Textiles EGP 100.00 now (was due 20 Dec) and set aside EGP 50.00, due 30 Dec. Mark each payment as paid on the purchase once it is done.');
    expect(late!.decision!.because![0]!.summary).toBe('Stock already received from Nile Textiles: EGP 100.00 is late (was due 20 Dec) and EGP 50.00 is due 30 Dec.');
    expect(late!.decision!.moneyAtStake).toMatchObject({ expected: 150, basis: 'EGP 100.00 that is late plus EGP 50.00 due within 7 days. It is cash to pay for stock, not a loss.' });
    expect(late!.summary).not.toContain('150');
    const [onlyLate] = purchasePaymentDrafts([purchase([pay('2026-12-20', 100), pay('2026-12-22', 30)])], today);
    expect(onlyLate!.suggestedAction).toMatch(/^Pay Nile Textiles EGP 130\.00 now \(the oldest was due 20 Dec\)\./);
    const [onlyComing] = purchasePaymentDrafts([purchase([pay('2026-12-24', 1500.5), pay('2026-12-28', 12.3)])], today);
    expect(onlyComing!.suggestedAction).toMatch(/^Set aside EGP 1,512\.80 for Nile Textiles, the first due today\./);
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
    expect(drafts[4]!.summary).toMatch(/3 more purchases have a payment late or due within 7 days\.$/);
    expect(drafts.slice(0, 4).some((d) => /more purchase/.test(d.summary))).toBe(false);
    expect(purchasePaymentDrafts(many.slice(2), today)[4]!.summary).toMatch(/One more purchase has a payment late/);
    expect(purchasePaymentDrafts(many.slice(3), today)[4]!.summary).not.toMatch(/more purchase/);
  });

  it('reads the store’s own day', async () => {
    const paymentsDue = vi.fn().mockResolvedValue([purchase([pay('2027-01-01')])]);
    const source = createPurchaseFindingSource({ storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), paymentsDue });
    expect(await source('s1', new Date('2026-12-24T12:00:00Z'))).toEqual([]);
    expect(await source('s1', new Date('2026-12-24T23:00:00Z'))).toHaveLength(1); // already 25 December in Cairo
    expect(paymentsDue.mock.calls).toEqual([['s1', '2026-12-31'], ['s1', '2027-01-01']]);
  });
});
