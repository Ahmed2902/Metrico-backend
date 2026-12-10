import { auditService } from '../../audit/index.js';
import { env } from '../../../config/env.js';
import { can } from '../../stores/index.js';
import { AppError } from '../../../errors/app-error.js';
import { invalidateStoreDecisionCaches } from '../../../lib/store-decision-cache.js';
import { encryptSecret } from '../../integrations/index.js';
import { decryptMetaCredentials } from './meta-credentials.js';
import type { MetaRepository } from '../meta.repository.js';
import type { MetaApiContext } from '../meta.types.js';
import { buildMetaAuthorizationUrl, verifyMetaOAuthState } from '../meta.utils.js';
import type { MetaApiService } from './meta-api.service.js';

const TOKEN_EXPIRY_SKEW_MS = 5 * 60_000;

export interface MetaConnectionContext extends MetaApiContext {
  scopes: string[];
  metaBusinessId: string | null;
  selectedAdAccountIds: string[];
  selectedCatalogIds: string[];
}

export class MetaAuthService {
  constructor(
    private readonly repository: MetaRepository,
    private readonly apiService: MetaApiService,
  ) {}

  async startInstall(userId: string, storeId: string) {
    await this.assertCanManageStore(userId, storeId);
    return buildMetaAuthorizationUrl(userId, storeId);
  }

  async startAdsManagementUpgrade(userId: string, storeId: string) {
    await this.assertCanManageStore(userId, storeId);
    return buildMetaAuthorizationUrl(userId, storeId, 'ADS_MANAGEMENT');
  }

  async completeInstall(code: string, state: string) {
    const context = verifyMetaOAuthState(state);
    await this.assertCanManageStore(context.userId, context.storeId);

    const exchanged = await this.apiService.exchangeAuthorizationCode(code);
    const inspection = await this.apiService.inspectAccessToken(exchanged.accessToken);
    if (!inspection.isValid || inspection.appId !== env.META_APP_ID) {
      throw new AppError('Meta returned an invalid access token', 401, 'INVALID_META_ACCESS_TOKEN');
    }
    this.assertBasePermissions(inspection.scopes);
    if (
      context.authorizationMode === 'ADS_MANAGEMENT' &&
      !inspection.scopes.includes('ads_management')
    ) {
      throw new AppError(
        'Meta did not grant the requested ads_management permission',
        403,
        'META_ADS_MANAGEMENT_REQUIRED',
      );
    }

    const expiresAt =
      inspection.expiresAt ??
      (exchanged.expiresInSeconds
        ? new Date(Date.now() + exchanged.expiresInSeconds * 1000)
        : null);

    const previous = await this.repository.findConnectionForStore(context.storeId);
    let resetAssets = Boolean(previous && previous.metaUserId !== inspection.userId);
    if (previous?.accessTokenCiphertext) {
      try {
        resetAssets ||= Boolean(decryptMetaCredentials(previous.accessTokenCiphertext).appId);
      } catch {
        // A corrupted old credential should not prevent reconnecting, or preserve its asset scope.
        resetAssets = true;
      }
    }

    const connection = await this.repository.upsertConnection({
      storeId: context.storeId,
      metaUserId: inspection.userId,
      accessTokenCiphertext: encryptSecret(exchanged.accessToken),
      tokenExpiresAt: expiresAt,
      scopes: inspection.scopes,
      apiVersion: env.META_API_VERSION,
      ...(resetAssets ? { resetAssets: true } : {}),
    });

    await invalidateStoreDecisionCaches(context.storeId);
    await auditService.recordQuietly({
      storeId: context.storeId,
      actorUserId: context.userId,
      action: 'connection.connected',
      summary: 'Connected Meta',
      targetType: 'provider',
      targetId: 'meta',
    });
    return {
      storeId: connection.storeId,
      connectionId: connection.id,
      metaUserId: inspection.userId,
      scopes: inspection.scopes,
      tokenExpiresAt: expiresAt,
    };
  }

  async getApiContext(storeId: string): Promise<MetaConnectionContext> {
    const connection = await this.repository.findConnectionForStore(storeId);
    if (!connection) {
      throw new AppError('Meta is not connected for this store', 409, 'META_NOT_CONNECTED');
    }
    if (connection.status !== 'ACTIVE') {
      throw new AppError(
        'Meta connection requires merchant attention',
        409,
        'META_CONNECTION_INACTIVE',
      );
    }
    try {
      this.assertBasePermissions(connection.scopes);
    } catch (error) {
      await this.repository.markConnectionReauthRequired(connection.id);
      await invalidateStoreDecisionCaches(storeId);
      throw error;
    }

    if (
      connection.tokenExpiresAt &&
      connection.tokenExpiresAt.getTime() <= Date.now() + TOKEN_EXPIRY_SKEW_MS
    ) {
      await this.repository.markConnectionReauthRequired(connection.id);
      await invalidateStoreDecisionCaches(storeId);
      throw new AppError('Meta access token requires reauthorization', 401, 'META_REAUTH_REQUIRED');
    }

    const credentials = decryptMetaCredentials(connection.accessTokenCiphertext);
    return {
      storeId,
      connectionId: connection.id,
      accessToken: credentials.accessToken,
      ...(credentials.appSecret ? { appSecret: credentials.appSecret } : {}),
      apiVersion: connection.apiVersion,
      scopes: connection.scopes,
      metaBusinessId: connection.metaBusinessId,
      selectedAdAccountIds: connection.selectedAdAccountIds,
      selectedCatalogIds: connection.selectedCatalogIds,
    };
  }

  private assertBasePermissions(scopes: string[]): void {
    if (!scopes.includes('ads_read')) {
      throw new AppError(
        'Meta did not grant the required ads_read permission',
        403,
        'META_ADS_READ_REQUIRED',
      );
    }
  }

  private async assertCanManageStore(userId: string, storeId: string): Promise<void> {
    const membership = await this.repository.findMembership(userId, storeId);
    if (!membership) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    if (!can(membership.role, 'manageConnections')) {
      throw new AppError('Insufficient store role', 403, 'FORBIDDEN');
    }
  }
}
