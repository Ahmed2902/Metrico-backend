import { z } from 'zod';

export const MEMORY_KINDS = ['FACT', 'PREFERENCE', 'DECISION', 'OUTCOME', 'NOTE'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const title = z.string().trim().min(1).max(120);
const body = z.string().trim().min(1).max(2000);
const related = {
  relatedType: z.enum(['PRODUCT', 'CAMPAIGN', 'AD', 'COLLECTION', 'CUSTOMER_SEGMENT', 'OTHER']).optional(),
  relatedId: z.string().trim().min(1).max(200).optional(),
  relatedLabel: z.string().trim().min(1).max(200).optional(),
};

export const memoryCreateSchema = z
  .object({ kind: z.enum(MEMORY_KINDS), title, body, occurredOn: day.optional(), followUpOn: day.optional(), ...related })
  .strict();

export const memoryUpdateSchema = z
  .object({
    kind: z.enum(MEMORY_KINDS).optional(),
    title: title.optional(),
    body: body.optional(),
    occurredOn: day.nullable().optional(),
    followUpOn: day.nullable().optional(),
    archived: z.boolean().optional(),
    ...related,
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to change');

export const memoryListSchema = z
  .object({
    kind: z.enum(MEMORY_KINDS).optional(),
    query: z.string().trim().min(1).max(200).optional(),
    includeArchived: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).default(0),
  })
  .strict();

export type MemoryCreateInput = z.infer<typeof memoryCreateSchema>;
export type MemoryUpdateInput = z.infer<typeof memoryUpdateSchema>;
export type MemoryListInput = z.infer<typeof memoryListSchema>;

/** Plain text only: a memory is never the place for a card number, a password or a customer's contact details. */
const SECRET_LIKE =
  /(\b\d{13,19}\b)|(\b(?:sk|pk|shpat|shpss|shpca|ghp|xox[bp])[-_][A-Za-z0-9_-]{16,})|([\w.+-]+@[\w-]+\.[\w.-]+)|(\b(?:password|passcode|api[ _-]?key|secret|token)\s*[:=]\s*\S{6,})/i;
export function looksSensitive(...texts: Array<string | undefined>): boolean {
  return texts.some((text) => text !== undefined && SECRET_LIKE.test(text));
}
