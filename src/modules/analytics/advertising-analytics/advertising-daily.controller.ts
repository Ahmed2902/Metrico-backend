import type { Request, Response } from 'express';
import { unifiedAdvertisingDailyQuerySchema } from '../../advertising/read/unified-advertising.schema.js';
import { advertisingDailyReadService } from './advertising-daily.read.service.js';

export class AdvertisingDailyController {
  read = async (req: Request, res: Response) => {
    res
      .status(200)
      .json(
        await advertisingDailyReadService.read(
          req.context.storeId!,
          unifiedAdvertisingDailyQuerySchema.parse(req.query),
        ),
      );
  };
}

export const advertisingDailyController = new AdvertisingDailyController();
