import { describe, expect, it } from 'vitest';

import { suggestedUnits } from '../../src/lib/suggested-units.js';

const base = { unitsPerDay: 2, leadTimeDays: 14, safetyBufferDays: 7, available: 20, coming: 0 };

describe('suggested units', () => {
  it('covers lead time, buffer and the cover days, less what is there and what is coming', () => {
    expect(suggestedUnits(base)).toBe(82); // 2 × (14 + 7 + 30) − 20
    expect(suggestedUnits({ ...base, coverDays: 60 })).toBe(142);
    expect(suggestedUnits({ ...base, coming: 50 })).toBe(32);
  });

  it('is never below zero, and zero without a pace', () => {
    expect(suggestedUnits({ ...base, coming: 500 })).toBe(0);
    expect(suggestedUnits({ ...base, unitsPerDay: 0, available: -5 })).toBe(0);
  });

  it('adds units owed on an oversold variant and rounds up without a floating-point extra', () => {
    expect(suggestedUnits({ ...base, available: -4 })).toBe(106);
    expect(suggestedUnits({ unitsPerDay: 0.1, leadTimeDays: 0, safetyBufferDays: 0, coverDays: 30, available: 0, coming: 0 })).toBe(3);
    expect(suggestedUnits({ unitsPerDay: 0.11, leadTimeDays: 0, safetyBufferDays: 0, coverDays: 30, available: 0, coming: 0 })).toBe(4);
  });
});
