import type { Request, Response } from 'express';
import { z } from 'zod';

import {
  metaBetaAccessService,
  type MetaBetaAccessService,
} from './meta-beta-access.service.js';

const submitSchema = z.object({
  facebookId: z.string().max(300),
  consent: z.boolean(),
});

export class MetaBetaAccessController {
  constructor(private readonly service: MetaBetaAccessService) {}

  get = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.getForStore(req.context.storeId!));
  };

  submit = async (req: Request, res: Response) => {
    const body = submitSchema.parse(req.body);
    res.status(201).json(await this.service.submit(req.context.storeId!, req.context.userId!, body));
  };
}

export const metaBetaAccessController = new MetaBetaAccessController(metaBetaAccessService);
