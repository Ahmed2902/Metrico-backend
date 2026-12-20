import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../../../errors/app-error.js';
import { toJsonSafe } from '../../meta/index.js';
import { canViewMoney } from '../../stores/index.js';
import { analyticsRangeQuerySchema } from '../../analytics-core/index.js';
import { PRODUCT_LEADERBOARD_SORTS, productLeaderboardService } from './product-leaderboard.service.js';
import { PRODUCT_FILTERS } from './product-status.js';

const productLeaderboardQuerySchema = analyticsRangeQuerySchema.and(
  z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    sort: z.enum(PRODUCT_LEADERBOARD_SORTS).default('REVENUE'),
    filter: z.enum(PRODUCT_FILTERS).default('ALL'),
    includeCatalog: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  }),
);

export class ProductLeaderboardController {
  read = async (req: Request, res: Response) => {
    const query = productLeaderboardQuerySchema.parse(req.query);
    // Ordering by profit or margin shows who earns most even with the figures hidden, so a Viewer may only sort by revenue.
    if (query.sort !== 'REVENUE' && !canViewMoney(req.context.role)) {
      throw new AppError('Insufficient store permissions', 403, 'FORBIDDEN', { capability: 'viewMoney' });
    }
    res.status(200).json(
      toJsonSafe(await productLeaderboardService.read(req.context.storeId!, query)),
    );
  };
}

export const productLeaderboardController = new ProductLeaderboardController();
