import type { Request, Response } from 'express';
import { z } from 'zod';

import { featureFlagService, type FeatureFlagService } from './feature-flags.service.js';

const bodySchema = z.object({ enabled: z.boolean() });

export class FeatureFlagController {
  constructor(private readonly service: FeatureFlagService) {}

  list = async (req: Request, res: Response) => {
    res.status(200).json({ flags: await this.service.list(req.context.storeId!) });
  };

  set = async (req: Request, res: Response) => {
    const key = z.string().min(1).max(64).parse(req.params.key);
    const { enabled } = bodySchema.parse(req.body);
    const change = await this.service.set(
      req.context.storeId!,
      key,
      enabled,
      req.context.userId ?? null,
    );
    res.status(200).json({ key, ...change });
  };
}

export const featureFlagController = new FeatureFlagController(featureFlagService);
