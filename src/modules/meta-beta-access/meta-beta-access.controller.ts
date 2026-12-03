import type { Request, Response } from 'express';
import { z } from 'zod';

import { META_BETA_STATUSES } from './meta-beta-access.policy.js';
import {
  metaBetaAccessService,
  type MetaBetaAccessService,
} from './meta-beta-access.service.js';

const submitSchema = z.object({
  identifier: z.string().max(320),
  consent: z.boolean(),
});
const idSchema = z.object({ requestId: z.string().uuid() });
const statusSchema = z.object({
  status: z.enum(META_BETA_STATUSES),
  // Internal only. Never returned to the merchant.
  reason: z.string().trim().max(500).optional(),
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

  withdraw = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.withdraw(req.context.storeId!, req.context.userId!));
  };

  operatorList = async (_req: Request, res: Response) => {
    res.setHeader('cache-control', 'no-store');
    res.status(200).json(await this.service.operatorQueue());
  };

  operatorSetStatus = async (req: Request, res: Response) => {
    const { requestId } = idSchema.parse(req.params);
    const body = statusSchema.parse(req.body);
    res
      .status(200)
      .json(
        await this.service.operatorSetStatus(
          requestId,
          body.status,
          body.reason ?? null,
          req.context.userId!,
        ),
      );
  };
}

export const metaBetaAccessController = new MetaBetaAccessController(metaBetaAccessService);
