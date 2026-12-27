import { z } from 'zod';

import { COMPARE_WITH } from '../../../lib/store-dates.js';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const dateSchema = z.string().refine(validDate, 'Expected a valid YYYY-MM-DD date');

export const analyticsReadControlSchema = z.object({
  fresh: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

export const analyticsRangeQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    days: z.coerce.number().int().min(1).max(365).default(30),
    accountId: z.string().trim().min(1).max(128).optional(),
  })
  .refine((value) => Boolean(value.from) === Boolean(value.to), {
    message: 'from and to must be provided together',
  });

/** For the reads that can compare with the same dates last year. Left out: the period just before. */
export const compareWithSchema = z.object({ compareWith: z.enum(COMPARE_WITH).optional() });

export const analyticsListQuerySchema = analyticsRangeQuerySchema.and(
  z.object({
    collectionId: z.string().uuid().optional(),
    search: z.string().trim().max(150).optional(),
    status: z.enum(['ACTIVE', 'DRAFT', 'ARCHIVED']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }),
);

export const analyticsEntityParamsSchema = z.object({
  entityId: z.string().uuid(),
});

export type AnalyticsRangeQuery = z.infer<typeof analyticsRangeQuerySchema>;
export type AnalyticsListQuery = z.infer<typeof analyticsListQuerySchema>;
