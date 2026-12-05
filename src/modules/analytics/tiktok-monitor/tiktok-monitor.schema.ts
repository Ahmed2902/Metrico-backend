import { z } from 'zod';
import { analyticsRangeQuerySchema } from '../../analytics-core/schema/analytics.schema.js';

export const tiktokMonitorQuerySchema = analyticsRangeQuerySchema.safeExtend({
  days: z.coerce.number().int().min(1).max(365).default(14),
  level: z.enum(['campaigns', 'groups', 'ads']).default('campaigns'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  fresh: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

export type TikTokMonitorQuery = z.infer<typeof tiktokMonitorQuerySchema>;
