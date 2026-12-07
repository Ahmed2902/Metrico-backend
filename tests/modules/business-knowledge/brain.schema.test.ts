import { describe, expect, it } from 'vitest';

import { LIMITS, emptyValue, looksLikePersonalData, sectionParamsSchema, sectionSchemas, BRAIN_SECTIONS } from '../../../src/modules/business-knowledge/brain.schema.js';

const uuid = '3f0f6e8e-4b52-4c0d-9a41-6f5d2c1a7b90';

describe('Business Brain sections (AHM-174)', () => {
  it('every section accepts its own empty value', () => {
    for (const section of BRAIN_SECTIONS) expect(sectionSchemas[section].safeParse(emptyValue[section]).success, section).toBe(true);
  });

  it('refuses personal data in personas: emails and phone numbers, in the name or the description', () => {
    const persona = (over: object) => sectionSchemas.PERSONAS.safeParse({ items: [{ name: 'Busy mums', description: 'Shop in the evening', ...over }] });
    expect(persona({}).success).toBe(true);
    expect(persona({ description: 'Contact sara@example.com' }).success).toBe(false);
    expect(persona({ description: 'Call +20 100 123 4567' }).success).toBe(false);
    expect(persona({ name: 'Ahmed 01001234567' }).success).toBe(false);
    expect(persona({ description: 'Mostly 25 to 34, three orders a year' }).success).toBe(true);
    expect(looksLikePersonalData('order 12345')).toBe(false);
    const message = persona({ description: 'a@b.co' });
    expect(message.success ? '' : message.error.issues[0]!.message).toMatch(/email address or phone number/);
  });

  it('enforces size limits on every list and field', () => {
    expect(sectionSchemas.RULES.safeParse({ items: Array.from({ length: LIMITS.rule.items + 1 }, () => ({ text: 'x' })) }).success).toBe(false);
    expect(sectionSchemas.RULES.safeParse({ items: [{ text: 'x'.repeat(LIMITS.rule.text + 1) }] }).success).toBe(false);
    expect(sectionSchemas.BRAND_VOICE.safeParse({ voice: 'x'.repeat(LIMITS.voice + 1), tone: '' }).success).toBe(false);
    expect(sectionSchemas.AD_POLICY.safeParse({ approvedClaims: [], bannedWords: Array.from({ length: LIMITS.adPolicy.words + 1 }, (_, i) => `w${i}`) }).success).toBe(false);
  });

  it('checks goals, seasonality dates and competitors', () => {
    expect(sectionSchemas.GOALS.safeParse({ targetMarginPercent: 120 }).success).toBe(false);
    expect(sectionSchemas.GOALS.safeParse({ targetMarginPercent: 35, targetRoas: 3 }).success).toBe(true);
    expect(sectionSchemas.GOALS.safeParse({ targetCostPerOrder: -1 }).success).toBe(false);
    const season = (startDate: string, endDate: string) => sectionSchemas.SEASONALITY.safeParse({ items: [{ name: 'Ramadan', startDate, endDate, expectedEffect: 'Sales up' }] });
    expect(season('2027-02-08', '2027-03-09').success).toBe(true);
    expect(season('2027-03-09', '2027-02-08').success).toBe(false);
    expect(season('2027-02-30', '2027-03-09').success).toBe(false);
    expect(sectionSchemas.COMPETITORS.safeParse({ items: [{ name: 'Rival', website: 'javascript:alert(1)', positioning: 'LOWER' }] }).success).toBe(false);
    expect(sectionSchemas.COMPETITORS.safeParse({ items: [{ name: 'Rival', website: 'https://rival.example', positioning: 'LOWER' }] }).success).toBe(true);
  });

  it('rejects unknown fields and bad product ids', () => {
    expect(sectionSchemas.GOALS.safeParse({ targetRoas: 3, extra: 1 }).success).toBe(false);
    expect(sectionSchemas.PRODUCT_FACTS.safeParse({ items: [{ productId: 'nope', facts: 'x' }] }).success).toBe(false);
    expect(sectionSchemas.PRODUCT_FACTS.safeParse({ items: [{ productId: uuid, hero: true, facts: 'Cotton' }] }).success).toBe(true);
  });

  it('maps section slugs and rejects unknown ones', () => {
    expect(sectionParamsSchema.parse({ section: 'brand-voice' }).section).toBe('BRAND_VOICE');
    expect(sectionParamsSchema.safeParse({ section: 'nope' }).success).toBe(false);
  });
});

describe('notes round trip', () => {
  it('ignores stored author fields on write', () => {
    const parsed = sectionSchemas.NOTES.parse({ items: [{ id: '8b1f5a52-7d4b-4a52-9d2e-2f0e3f9f8a11', text: 'x', authorName: 'A', authorUserId: null, createdAt: '2026-01-01T00:00:00.000Z' }] });
    expect(parsed.items[0]).toEqual({ id: '8b1f5a52-7d4b-4a52-9d2e-2f0e3f9f8a11', text: 'x' });
  });
});
