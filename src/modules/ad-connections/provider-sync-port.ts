/**
 * Provider controllers ask for a manual sync without importing the advertising reconciliation
 * service, which sits above them and imports the providers. The service registers itself when its
 * module loads, which the API router does through `advertising-reconciliation.routes.ts`.
 */
export type ProviderSyncProvider = 'META' | 'TIKTOK' | 'GOOGLE_ADS';

export interface ManualSyncResult {
  status: string;
  [key: string]: unknown;
}

export interface ProviderSyncRequester {
  requestManual(storeId: string, provider: string): Promise<ManualSyncResult>;
}

let requester: ProviderSyncRequester | null = null;

export function registerProviderSyncRequester(next: ProviderSyncRequester): void {
  requester = next;
}

export function requestProviderSync(storeId: string, provider: ProviderSyncProvider) {
  if (!requester) throw new Error('Provider sync requester is not registered');
  return requester.requestManual(storeId, provider);
}
