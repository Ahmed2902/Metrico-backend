import type { Request, Response } from 'express';

import { analyticsWorkspaceCachedReads } from '../../../lib/store-decision-cache.js';
import { adManagerQuerySchema, adManagerService, type AdManagerService } from '../../advertising/index.js';

export class AdManagerController {
  constructor(private readonly manager: Pick<AdManagerService, 'read'> = adManagerService) {}

  read = async (req: Request, res: Response) => {
    const storeId = req.context.storeId!;
    const query = adManagerQuerySchema.parse(req.query);
    const key = `${storeId}:ad-manager:${JSON.stringify(query)}`;
    const payload = await analyticsWorkspaceCachedReads.run(key, async () => this.manager.read(storeId, query), { fresh: req.query.fresh === 'true', versionScope: storeId });
    res.status(200).json(payload);
  };
}

export const adManagerController = new AdManagerController();
