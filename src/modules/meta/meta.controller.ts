import { disconnectAdvertisingProvider } from '../integrations/provider-disconnect.service.js';
import { conversionDeliveryService } from '../conversion-delivery/conversion-delivery.service.js';
import type { Request, Response } from 'express';
import { AppError } from '../../errors/app-error.js';
import { withProviderReturnShop } from '../integrations/provider-return.js';
import { advertisingReconciliationService } from '../advertising/reconciliation/advertising-reconciliation.service.js';
import { billingService, type BillingService } from '../billing/billing.service.js';
import {
  metaAdListQuerySchema,
  metaAdParamsSchema,
  metaAdSetListQuerySchema,
  metaCallbackSchema,
  metaCampaignListQuerySchema,
  metaCatalogItemsQuerySchema,
  metaCatalogParamsSchema,
  metaConfigureAssetsSchema,
  metaConfigureCatalogsSchema,
  metaInsightsListQuerySchema,
  metaInsightsSyncSchema,
  metaManualTokenSchema,
  metaManualCapiSchema,
} from './meta.schema.js';
import { metaService, type MetaService } from './meta.service.js';
import {
  buildMetaErrorRedirect,
  buildMetaSuccessRedirect,
  verifyMetaOAuthState,
} from './meta.utils.js';

type ProviderBillingGuard = Pick<BillingService, 'requireAdProvider' | 'confirmAdProvider'>;

export class MetaController {
  constructor(
    private readonly service: MetaService,
    private readonly billing?: ProviderBillingGuard,
  ) {}

  startInstall = async (req: Request, res: Response) => {
    res
      .status(200)
      .json(await this.service.startOAuthInstall(req.context.userId!, req.context.storeId!));
  };

  connectManualToken = async (req: Request, res: Response) => {
    const input = metaManualTokenSchema.parse(req.body);
    const result = await this.service.connectManualToken(
      req.context.userId!,
      req.context.storeId!,
      input,
    );
    if (this.billing) await this.billing.confirmAdProvider(req.context.storeId!, 'META');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(result);
  };

  connectManualCapi = async (req: Request, res: Response) => {
    const input = metaManualCapiSchema.parse(req.body);
    const result = await conversionDeliveryService.configureDestination(req.context.storeId!, {
      provider: 'META',
      externalId: input.datasetId,
      displayName: 'Manual Meta dataset',
      accessToken: input.accessToken,
      config: {
        deliveryMode: 'SHADOW',
        funnelEvents: true,
        enhancedMatching: false,
        browserEvents: false,
        overlapPolicy: 'STRIDE_EXCLUSIVE',
        testEventCode: input.testEventCode,
      },
    });
    if (this.billing) await this.billing.confirmAdProvider(req.context.storeId!, 'META');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(result);
  };

  completeInstall = async (req: Request, res: Response) => {
    const rawState = typeof req.query.state === 'string' ? req.query.state : undefined;
    const context = verifyMetaOAuthState(rawState);

    if (typeof req.query.error === 'string') {
      res.redirect(
        303,
        await withProviderReturnShop(
          buildMetaErrorRedirect(context.storeId, 'META_OAUTH_DENIED'),
          context.storeId,
        ),
      );
      return;
    }

    try {
      const query = metaCallbackSchema.parse({ code: req.query.code, state: rawState });
      if (this.billing) await this.billing.requireAdProvider(context.storeId, 'META');
      const result = await this.service.completeOAuthInstall(query.code, query.state);
      if (this.billing) await this.billing.confirmAdProvider(result.storeId, 'META');
      res.redirect(
        303,
        await withProviderReturnShop(buildMetaSuccessRedirect(result.storeId), result.storeId),
      );
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'META_OAUTH_FAILED';
      res.redirect(
        303,
        await withProviderReturnShop(
          buildMetaErrorRedirect(context.storeId, code),
          context.storeId,
        ),
      );
    }
  };

  disconnect = async (req: Request, res: Response) => {
    res.status(200).json(await disconnectAdvertisingProvider(req.context.storeId!, 'META'));
  };

  status = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.getStatus(req.context.storeId!));
  };

  assets = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.discoverAssets(req.context.storeId!));
  };

  configure = async (req: Request, res: Response) => {
    res
      .status(200)
      .json(
        await this.service.configureAssets(
          req.context.storeId!,
          metaConfigureAssetsSchema.parse(req.body),
        ),
      );
  };

  configureCatalogs = async (req: Request, res: Response) => {
    const { catalogIds } = metaConfigureCatalogsSchema.parse(req.body);
    res.status(200).json(await this.service.configureCatalogs(req.context.storeId!, catalogIds));
  };

  sync = async (req: Request, res: Response) => {
    const result = await advertisingReconciliationService.requestManual(
      req.context.storeId!,
      'META',
    );
    res.status(result.status === 'COOLDOWN' ? 200 : 202).json(result);
  };

  syncCatalogs = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.syncCatalogs(req.context.storeId!));
  };

  syncInsights = async (req: Request, res: Response) => {
    const { lookbackDays } = metaInsightsSyncSchema.parse(req.body ?? {});
    res.status(200).json(await this.service.syncInsights(req.context.storeId!, lookbackDays));
  };

  adAccounts = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.listAdAccounts(req.context.storeId!));
  };

  campaigns = async (req: Request, res: Response) => {
    res
      .status(200)
      .json(
        await this.service.listCampaigns(
          req.context.storeId!,
          metaCampaignListQuerySchema.parse(req.query),
        ),
      );
  };

  adSets = async (req: Request, res: Response) => {
    res
      .status(200)
      .json(
        await this.service.listAdSets(
          req.context.storeId!,
          metaAdSetListQuerySchema.parse(req.query),
        ),
      );
  };

  ads = async (req: Request, res: Response) => {
    res
      .status(200)
      .json(
        await this.service.listAds(req.context.storeId!, metaAdListQuerySchema.parse(req.query)),
      );
  };

  ad = async (req: Request, res: Response) => {
    const { adId } = metaAdParamsSchema.parse(req.params);
    res.status(200).json(await this.service.getAd(req.context.storeId!, adId));
  };

  catalogs = async (req: Request, res: Response) => {
    res.status(200).json(await this.service.listCatalogs(req.context.storeId!));
  };

  catalogItems = async (req: Request, res: Response) => {
    const { catalogId } = metaCatalogParamsSchema.parse(req.params);
    const { page, limit } = metaCatalogItemsQuerySchema.parse(req.query);
    res
      .status(200)
      .json(await this.service.listCatalogItems(req.context.storeId!, catalogId, page, limit));
  };

  insights = async (req: Request, res: Response) => {
    res
      .status(200)
      .json(
        await this.service.listInsights(
          req.context.storeId!,
          metaInsightsListQuerySchema.parse(req.query),
        ),
      );
  };
}

export const metaController = new MetaController(metaService, billingService);
