import type { Request, Response } from 'express';
import { z } from 'zod';
import { analyticsEntityParamsSchema, analyticsRangeQuerySchema } from '../../analytics-core/schema/analytics.schema.js';
import { productDetailSupportService } from './product-detail-support.service.js';

const productImageIdsSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value) =>
    value
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.string().uuid()).min(1).max(100));

function productId(req: Request): string {
  return analyticsEntityParamsSchema.parse({ entityId: req.params.productId }).entityId;
}

export class ProductDetailSupportController {
  catalog = async (req: Request, res: Response) => {
    const query = z
      .object({
        search: z.string().trim().max(150).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20),
      })
      .parse(req.query);
    res.status(200).json(await productDetailSupportService.catalog(req.context.storeId!, query));
  };

  images = async (req: Request, res: Response) => {
    const ids = [...new Set(productImageIdsSchema.parse(req.query.ids))];
    res.status(200).json(await productDetailSupportService.images(req.context.storeId!, ids));
  };

  inventoryHistory = async (req: Request, res: Response) => {
    res
      .status(200)
      .json(
        await productDetailSupportService.inventoryHistory(
          req.context.storeId!,
          productId(req),
          analyticsRangeQuerySchema.parse(req.query),
        ),
      );
  };
}

export const productDetailSupportController = new ProductDetailSupportController();
