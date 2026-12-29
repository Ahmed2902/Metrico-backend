import { describe, expect, it } from 'vitest';

import { completePaymentValue } from '../../../src/modules/tiktok/insights/tiktok-payment-value.js';

const row = (value: unknown, roas: unknown, spend: unknown) => completePaymentValue({ total_complete_payment_rate: value, complete_payment_roas: roas, spend });

describe('the sales value of a TikTok row', () => {
  it('is money when it is TikTok’s own return times the spend, within the rounding of the return', () => {
    expect(row('4200.00', '4.20', '1000.00')).toBe(4200);
    expect(row('4204.90', '4.20', '1000.00')).toBe(4204.9);
    expect(row('0.00', '0.00', '250.00')).toBe(0);
    expect(row('0', '0', '0')).toBe(0);
  });

  it('is Unknown when it does not match: a real rate, a wrong amount, or a sale on a day without spend', () => {
    expect(row('0.25', '4.20', '1000')).toBeNull();
    expect(row('4300', '4.20', '1000')).toBeNull();
    expect(row('300', '0', '0')).toBeNull();
    expect(row('300', '0', '100')).toBeNull();
  });

  it('is Unknown when TikTok did not send one of the three', () => {
    expect(row(undefined, '4.2', '1000')).toBeNull();
    expect(row('4200', null, '1000')).toBeNull();
    expect(row('4200', '4.2', '-')).toBeNull();
    expect(row('-5', '-0.05', '100')).toBeNull();
  });
});
