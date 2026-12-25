import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ storeFeatureFlag: { findMany: vi.fn() } }));
vi.mock('../../../src/lib/prisma.js', () => ({ prisma: db }));

import { lineRuleOf } from '../../../src/modules/feature-flags/index.js';

const on = (...keys: string[]) => db.storeFeatureFlag.findMany.mockResolvedValue(keys.map((key) => ({ key })));

describe('the line rule of a store', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [[], { discountNet: false, withoutTax: false }],
    [['order-discount-net'], { discountNet: true, withoutTax: false }],
    [['order-discount-net', 'sales-without-tax'], { discountNet: true, withoutTax: true }],
    // The tax belongs to the line after all discounts: alone it changes nothing.
    [['sales-without-tax'], { discountNet: false, withoutTax: false }],
  ])('%j', async (keys, expected) => {
    on(...keys);
    expect(await lineRuleOf('s1')).toEqual(expected);
    expect(db.storeFeatureFlag.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { storeId: 's1', key: { in: ['order-discount-net', 'sales-without-tax'] }, enabled: true } }));
  });

  it('fails when the switches cannot be read, and never answers "off"', async () => {
    db.storeFeatureFlag.findMany.mockRejectedValue(new Error('db'));
    await expect(lineRuleOf('s1')).rejects.toThrow('db');
  });
});
