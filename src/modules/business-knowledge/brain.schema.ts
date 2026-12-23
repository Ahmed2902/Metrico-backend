import { z } from 'zod';

import { isFacebookUrl } from './competitor-links.js';

/**
 * Business Brain sections (AHM-174, 03.1). Every field has a size limit so a connected AI gets a small, predictable response.
 * Customer personal data is refused in personas.
 */
export const BRAIN_SECTIONS = ['BRAND_VOICE', 'GOALS', 'RULES', 'NOTES', 'SEASONALITY', 'COMPETITORS', 'AD_POLICY', 'PERSONAS', 'PRODUCT_FACTS'] as const;
export type BrainSection = (typeof BRAIN_SECTIONS)[number];

/** URL form of each section. */
export const SECTION_SLUGS: Record<BrainSection, string> = {
  BRAND_VOICE: 'brand-voice',
  GOALS: 'goals',
  RULES: 'rules',
  NOTES: 'notes',
  SEASONALITY: 'seasonality',
  COMPETITORS: 'competitors',
  AD_POLICY: 'ad-policy',
  PERSONAS: 'personas',
  PRODUCT_FACTS: 'product-facts',
};
const SLUG_TO_SECTION = new Map(Object.entries(SECTION_SLUGS).map(([section, slug]) => [slug, section as BrainSection]));
export const sectionParamsSchema = z.object({
  section: z.string().transform((slug, ctx) => {
    const section = SLUG_TO_SECTION.get(slug);
    if (!section) ctx.addIssue({ code: 'custom', message: `Unknown section. Use one of: ${[...SLUG_TO_SECTION.keys()].join(', ')}` });
    return section as BrainSection;
  }),
});

export const LIMITS = {
  voice: 1500,
  tone: 600,
  rule: { text: 300, items: 50 },
  note: { text: 1000, items: 100 },
  season: { name: 80, effect: 300, items: 24 },
  competitor: { name: 80, website: 200, note: 300, items: 20, pageUrl: 300, pageId: 25, priceNote: 400, priceNotes: 30 },
  adPolicy: { claim: 160, claims: 50, word: 60, words: 100 },
  persona: { name: 80, description: 600, items: 12 },
  productFact: { facts: 800, items: 100 },
} as const;

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
// Seven or more digits, allowing spaces, dashes, dots and brackets between them: a phone number.
const PHONE = /(?:\+?\d[\s().-]?){7,}/;
export const looksLikePersonalData = (text: string) => EMAIL.test(text) || PHONE.test(text);
const noPersonalData = (text: string) => !looksLikePersonalData(text);
const PERSONAL_DATA_MESSAGE = 'Personas describe groups of customers. Remove any email address or phone number.';

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).default('');
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, 'Not a real date');
const id = z.uuid().optional();
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max);

const nullableNumber = (max: number) => z.number().finite().min(0).max(max).nullable().default(null);

export const sectionSchemas = {
  BRAND_VOICE: z.object({ voice: optionalText(LIMITS.voice), tone: optionalText(LIMITS.tone) }).strict(),
  GOALS: z
    .object({
      targetMarginPercent: nullableNumber(100),
      targetCostPerOrder: nullableNumber(1_000_000),
      targetRoas: nullableNumber(1000),
      monthlyRevenueTarget: nullableNumber(1_000_000_000),
      /** Hours an open order may wait before Home's "Needs attention" lists it (AHM-314). Null: 24. */
      unfulfilledAfterHours: nullableNumber(720),
      // Guardrails (AHM-292): hard limits the Advisor checks. Null = not set, and nothing runs. Advice only; nothing acts on a platform.
      maxDailyAdSpend: nullableNumber(1_000_000_000),
      minContributionMarginPercent: nullableNumber(100),
      maxRefusalRatePercent: nullableNumber(100),
      maxDailyAdSpendMeta: nullableNumber(1_000_000_000),
      maxDailyAdSpendTiktok: nullableNumber(1_000_000_000),
      maxDailyAdSpendGoogle: nullableNumber(1_000_000_000),
      maxCampaignSpendSharePercent: nullableNumber(100),
      minCashPosition: nullableNumber(1_000_000_000),
      /** Warn when an ad account has fewer days of spend left than this (AHM-298). Null: 2. */
      adFundsWarningDays: nullableNumber(30),
    })
    .strict(),
  RULES: z.object({ items: list(z.object({ id, text: text(LIMITS.rule.text) }).strict(), LIMITS.rule.items) }).strict(),
  // Stored notes carry author fields. They are ignored on write (the server keeps the original author), so a note can be sent back as read.
  NOTES: z.object({ items: list(z.object({ id, text: text(LIMITS.note.text) }).strip(), LIMITS.note.items) }).strict(),
  SEASONALITY: z
    .object({
      items: list(
        z
          .object({ id, name: text(LIMITS.season.name), startDate: dateOnly, endDate: dateOnly, expectedEffect: optionalText(LIMITS.season.effect) })
          .strict()
          .refine((v) => v.startDate <= v.endDate, { path: ['endDate'], message: 'The end date must not be before the start date' }),
        LIMITS.season.items,
      ),
    })
    .strict(),
  COMPETITORS: z
    .object({
      items: list(
        z
          .object({ id, name: text(LIMITS.competitor.name), website: z.url({ protocol: /^https?$/ }).max(LIMITS.competitor.website).optional(), positioning: z.enum(['LOWER', 'SIMILAR', 'HIGHER']),
            note: optionalText(LIMITS.competitor.note),
            // Meta Ad Library (AHM-305). Both optional; the page ID wins when both are given.
            facebookPage: z.url({ protocol: /^https?$/ }).max(LIMITS.competitor.pageUrl).refine(isFacebookUrl, 'Use a facebook.com page link').optional(),
            facebookPageId: z.string().trim().regex(/^\d{5,25}$/, 'A Facebook page ID is digits only').optional(),
            // Dated notes on the competitor's prices and offers. Who and when it was saved live in the section history.
            priceNotes: list(z.object({ date: dateOnly, text: text(LIMITS.competitor.priceNote) }).strict(), LIMITS.competitor.priceNotes).default([]),
          })
          .strict(),
        LIMITS.competitor.items,
      ),
    })
    .strict(),
  AD_POLICY: z
    .object({
      approvedClaims: list(text(LIMITS.adPolicy.claim), LIMITS.adPolicy.claims),
      bannedWords: list(text(LIMITS.adPolicy.word), LIMITS.adPolicy.words),
    })
    .strict(),
  PERSONAS: z
    .object({
      items: list(
        z
          .object({
            id,
            name: text(LIMITS.persona.name).refine(noPersonalData, PERSONAL_DATA_MESSAGE),
            description: optionalText(LIMITS.persona.description).refine(noPersonalData, PERSONAL_DATA_MESSAGE),
          })
          .strict(),
        LIMITS.persona.items,
      ),
    })
    .strict(),
  PRODUCT_FACTS: z
    .object({ items: list(z.object({ id, productId: z.uuid(), hero: z.boolean().default(false), facts: optionalText(LIMITS.productFact.facts) }).strict(), LIMITS.productFact.items) })
    .strict(),
} satisfies Record<BrainSection, z.ZodType>;

export const emptyValue: Record<BrainSection, unknown> = {
  BRAND_VOICE: { voice: '', tone: '' },
  GOALS: { targetMarginPercent: null, targetCostPerOrder: null, targetRoas: null, monthlyRevenueTarget: null, unfulfilledAfterHours: null, maxDailyAdSpend: null, minContributionMarginPercent: null, maxRefusalRatePercent: null, maxDailyAdSpendMeta: null, maxDailyAdSpendTiktok: null, maxDailyAdSpendGoogle: null, maxCampaignSpendSharePercent: null, minCashPosition: null, adFundsWarningDays: null },
  RULES: { items: [] },
  NOTES: { items: [] },
  SEASONALITY: { items: [] },
  COMPETITORS: { items: [] },
  AD_POLICY: { approvedClaims: [], bannedWords: [] },
  PERSONAS: { items: [] },
  PRODUCT_FACTS: { items: [] },
};

export const updateBodySchema = z.object({
  value: z.unknown(),
  /** The version the editor was looking at. A different current version is a 409, so nobody overwrites another's change. */
  expectedVersion: z.number().int().min(0).optional(),
});
export const historyQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
