import type { Request, Response } from 'express';
import { z } from 'zod';
import { orderAttributionService, type OrderAttributionService } from './order-attribution.service.js';

const paramsSchema = z.object({ orderId: z.string().uuid() });

export class OrderAttributionController {
  constructor(private readonly service: OrderAttributionService = orderAttributionService) {}

  read = async (req: Request, res: Response) => {
    const { orderId } = paramsSchema.parse(req.params);
    res.status(200).json(await this.service.read(req.context.storeId!, orderId));
  };
}

export const orderAttributionController = new OrderAttributionController();
