import { describe, expect, it } from 'vitest';
import {
  applyOrderEdit,
  canonicalOrderKey,
  deriveOrderFacts,
  type OrderFactsInput,
} from '../../../src/modules/commerce/order-facts.js';

// FXT-COM-001 / FXT-REV-001 (Shopify-only cases). Courier-backed REV-01/05/06 and TZ-05 are out of scope.
const base: OrderFactsInput = {
  shopifyOrderId: 'gid://shopify/Order/1',
  shopifyCreatedAt: new Date('2026-12-01T22:30:00.000Z'),
  cancelledAt: null,
  isTest: false,
  isB2B: false,
  displayFinancialStatus: 'PAID',
  displayFulfillmentStatus: 'UNFULFILLED',
  currencyCode: 'EGP',
  total: 1000,
  refundedTotal: 0,
  timezone: 'Africa/Cairo',
};
const facts = (o: Partial<OrderFactsInput> = {}) => deriveOrderFacts({ ...base, ...o });

describe('canonical order facts', () => {
  it('new genuine paid order: demand + immediate Assumed revenue at order creation', () => {
    const f = facts();
    expect(f.demandEligible).toBe(true);
    expect(f.revenueEligible).toBe(true);
    expect(f.revenueState).toBe('ASSUMED');
    expect(f.assumedAt).toEqual(base.shopifyCreatedAt);
    expect(f.revenueState).not.toBe('DELIVERED');
  });

  it('uses the store timezone for the original-order cohort date', () => {
    expect(facts().cohortDate).toBe('2026-12-02'); // 22:30Z is 00:30 next day in Cairo
    expect(facts({ timezone: 'UTC' }).cohortDate).toBe('2026-12-01');
  });

  it.each(['PENDING', 'UNPAID', 'AUTHORIZED'])(
    'COD/unpaid (%s) keeps demand and Assumed revenue',
    (status) => {
      const f = facts({ displayFinancialStatus: status });
      expect(f.demandEligible).toBe(true);
      expect(f.revenueState).toBe('ASSUMED');
    },
  );

  it('test orders are excluded from demand and revenue', () => {
    const f = facts({ isTest: true });
    expect(f.existence).toBe('TEST');
    expect(f.demandEligible).toBe(false);
    expect(f.revenueEligible).toBe(false);
    expect(f.revenueState).toBe('EXCLUDED');
    expect(f.assumedAt).toBeNull();
  });

  it('B2B orders are included and flagged', () => {
    const f = facts({ isB2B: true });
    expect(f.isB2B).toBe(true);
    expect(f.demandEligible).toBe(true);
    expect(f.revenueState).toBe('ASSUMED');
  });

  it('cancelled orders keep demand eligibility but lose positive revenue, source facts retained', () => {
    const f = facts({ cancelledAt: new Date('2026-12-02T08:00:00.000Z') });
    expect(f.cancelled).toBe(true);
    expect(f.demandEligible).toBe(true);
    expect(f.revenueEligible).toBe(false);
    expect(f.revenueState).toBe('EXCLUDED');
    expect(f.reasons).toContain('CANCELLED');
  });

  it('classifies refunds without inventing amounts', () => {
    expect(facts({ refundedTotal: 0 }).refund).toBe('NONE');
    expect(facts({ refundedTotal: 250 }).refund).toBe('PARTIAL');
    expect(facts({ refundedTotal: 1000, displayFinancialStatus: 'REFUNDED' }).refund).toBe('FULL');
    expect(facts({ refundedTotal: null, displayFinancialStatus: 'PAID' }).refund).toBe('UNKNOWN');
  });

  it('missing facts stay Unknown, never coerced', () => {
    const f = facts({ isTest: null, displayFinancialStatus: null });
    expect(f.existence).toBe('UNKNOWN');
    expect(f.demandEligible).toBeNull();
    expect(f.revenueEligible).toBeNull();
    expect(f.revenueState).toBe('UNKNOWN');
    expect(f.payment).toBe('UNKNOWN');
  });

  it('demand eligibility does not depend on payment status', () => {
    for (const status of ['PAID', 'PENDING', 'UNPAID', 'VOIDED', 'REFUNDED', null]) {
      expect(facts({ displayFinancialStatus: status }).demandEligible).toBe(true);
    }
  });

  it('Shopify fulfillment is not courier delivery', () => {
    const f = facts({ displayFulfillmentStatus: 'FULFILLED' });
    expect(f.revenueState).toBe('ASSUMED');
    expect(f.revenueState).not.toBe('DELIVERED');
  });

  describe('courier connection (REV-02) without courier-backed rules', () => {
    it('new unmatched order while courier connected is Pending/Unverified', () => {
      const f = facts({ courier: { connected: true } });
      expect(f.revenueState).toBe('PENDING_UNVERIFIED');
      expect(f.demandEligible).toBe(true);
      expect(f.assumedAt).toBeNull();
    });

    it('previously Assumed order stays Assumed after courier connects', () => {
      const f = facts({ courier: { connected: true, assumedBeforeConnection: true } });
      expect(f.revenueState).toBe('ASSUMED');
    });

    it('verified matched delivery reconciles the assumption once, keeping demand unchanged', () => {
      const before = facts();
      const after = facts({
        courier: { connected: true, assumedBeforeConnection: true, verifiedOutcome: 'DELIVERED' },
      });
      expect(after.revenueState).toBe('DELIVERED');
      expect(after.demandEligible).toBe(before.demandEligible);
      expect(after.shopifyOrderId).toBe(before.shopifyOrderId);
    });

    it('verified return/failed removes positive revenue but keeps demand', () => {
      const f = facts({ courier: { connected: true, verifiedOutcome: 'RETURNED' } });
      expect(f.revenueState).toBe('EXCLUDED');
      expect(f.demandEligible).toBe(true);
    });

    it('preserves a cancellation vs delivery conflict (COM-10)', () => {
      const f = facts({
        cancelledAt: new Date('2026-12-02T08:00:00.000Z'),
        courier: { connected: true, verifiedOutcome: 'DELIVERED' },
      });
      expect(f.reasons).toContain('CANCELLATION_DELIVERY_CONFLICT');
    });
  });

  it('edits update the same store-scoped identity without duplicates', () => {
    const key = canonicalOrderKey('store-1', base.shopifyOrderId);
    const first = applyOrderEdit(new Map(), 'store-1', base);
    const edited = applyOrderEdit(first, 'store-1', { ...base, total: 1200 });
    expect(edited.size).toBe(1);
    expect(edited.get(key)?.total).toBe(1200);
    expect(applyOrderEdit(edited, 'store-2', base).size).toBe(2);
  });
});
