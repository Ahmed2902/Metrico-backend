import type { Request, Response } from 'express';
import { z } from 'zod';
import { purchaseRoutingPreview } from './routing-preview.js';
import { customerOrderJourney } from './customer-journey.js';
import { acquisitionAnalytics } from './signal-diagnostics.js';
export const conversionDeliveryController = {
  routingPreview: async (req: Request, res: Response) => {
    res.json(
      await purchaseRoutingPreview(
        req.context.storeId!,
        z.string().uuid().parse(req.params.orderId),
      ),
    );
  },
  customerJourney: async (req: Request, res: Response) => {
    res.json(
      await customerOrderJourney(req.context.storeId!, z.string().uuid().parse(req.params.orderId)),
    );
  },
  acquisition: async (req: Request, res: Response) => {
    res.json(await acquisitionAnalytics(req.context.storeId!));
  },
};
