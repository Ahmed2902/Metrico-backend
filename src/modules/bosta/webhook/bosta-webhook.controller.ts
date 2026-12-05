import type { Request, Response } from 'express';

import { BOSTA_WEBHOOK_HEADER } from '../connection/bosta-connection.service.js';
import { bostaWebhookService, type BostaWebhookService } from './bosta-webhook.service.js';

export class BostaWebhookController {
  constructor(private readonly service: BostaWebhookService) {}

  receive = async (req: Request, res: Response) => {
    const token = String(req.params.token ?? '');
    const result = await this.service.receive({
      token,
      secret: req.header(BOSTA_WEBHOOK_HEADER) ?? undefined,
      body: req.body,
    });
    res.status(200).json(result);
  };
}

export const bostaWebhookController = new BostaWebhookController(bostaWebhookService);
