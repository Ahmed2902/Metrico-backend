import type { Request, Response } from 'express';

import { bostaSyncService } from '../sync/bosta-sync.service.js';
import { bostaHistoryImportService } from '../history/bosta-history-import.service.js';
import { bostaFeeSettingsSchema } from '../bosta.fees.js';
import { bostaConnectSchema, bostaHistoryImportSchema } from '../bosta.schema.js';
import {
  bostaConnectionService,
  type BostaConnectionService,
} from './bosta-connection.service.js';

export class BostaConnectionController {
  constructor(private readonly service: BostaConnectionService) {}

  status = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.status(req.context.storeId!));
  };

  connect = async (req: Request, res: Response) => {
    const { apiKey } = bostaConnectSchema.parse(req.body);
    // The response carries the webhook secret once; it must never be cached.
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json(await this.service.connect(req.context.storeId!, apiKey));
  };

  rotateWebhook = async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(await this.service.rotateWebhook(req.context.storeId!));
  };

  sync = async (req: Request, res: Response) => {
    res.status(200).json(await bostaSyncService.syncStore(req.context.storeId!));
  };

  /** Starts or continues reading past shipments from Bosta. Returns the progress. */
  historyImport = async (req: Request, res: Response) => {
    const { months } = bostaHistoryImportSchema.parse(req.body ?? {});
    res.status(200).json({ historyImport: await bostaHistoryImportService.start(req.context.storeId!, { months }) });
  };

  fees = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.saveFees(req.context.storeId!, bostaFeeSettingsSchema.parse(req.body)));
  };

  disconnect = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.disconnect(req.context.storeId!));
  };
}

export const bostaConnectionController = new BostaConnectionController(bostaConnectionService);
