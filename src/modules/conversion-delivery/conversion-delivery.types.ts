import type { RoutingSummary, RoutingTouch } from './source-routing.js';
import type { MatchEvidence } from './matching.js';
import type {
  AdvertisingProvider,
  ConversionDelivery,
  ConversionDestination,
} from '../../generated/prisma/client.js';

export const GOOGLE_DATA_MANAGER_SCOPE = 'https://www.googleapis.com/auth/datamanager';

export type GoogleConsentMode = 'ACCOUNT_DEFAULT' | 'GRANTED';
export type ConversionAuthSource =
  'META_CONNECTION' | 'GOOGLE_ADS_CONNECTION' | 'TIKTOK_CONNECTION' | 'MAKE_CONNECTION';

export type ConversionDestinationConfig = {
  deliveryMode?: 'LIVE' | 'SHADOW' | 'PAUSED';
  enhancedMatching?: boolean;
  funnelEvents?: boolean;
  browserEvents?: boolean;
  overlapPolicy?: 'UNCONFIRMED' | 'OTHER_TRACKER' | 'STRIDE_EXCLUSIVE';
  catalogId?: string | null;
  testEventCode?: string;
  customerId?: string;
  loginCustomerId?: string;
  googleConsentMode?: GoogleConsentMode;
  authSource?: ConversionAuthSource;
  adAccountId?: string;
  advertiserId?: string;
};

export type PurchaseCandidate = {
  purchaseFacts?: unknown;
  sourceName?: string | null;
  isB2B?: boolean;
  journeyTouches?: RoutingTouch[];
  sourceEventId?: string | null;
  sourceGenerationAt?: Date | null;
  browserMatchAvailable?: boolean;
  routing?: RoutingSummary;
  orderId: string;
  storeId: string;
  shopifyOrderId: string;
  eventAt: Date;
  value: string;
  currencyCode: string;
  eventSourceUrl: string | null;
  metaClickId: string | null;
  metaClickEventAt: Date | null;
  googleClickIdKind?: string | null;
  googleClickId: string | null;
  googleClickEventAt: Date | null;
  tiktokClickId: string | null;
  tiktokClickEventAt: Date | null;
};

export type DeliveryClaim = ConversionDelivery & {
  destination: ConversionDestination;
  // Only supplied by an explicit isolated test, never read from live destination config.
  testEventCode?: string;
  customerIdentityKey?: string;
  matchingReasonCode?: string;
  match?: MatchEvidence;
  contents?: Array<{ id: string; quantity?: number; itemPrice?: number }>;
  contentFacts?: {
    observedItems: number;
    mappedItems: number;
    ambiguousItems: number;
    truncated: boolean;
  };
};

export type ProviderDeliveryResult = {
  providerRequestId: string | null;
  validationWarningCount?: number;
};

// Required after any asynchronous credential preparation and before the provider HTTP request.
export type BeforeConversionSend = () => Promise<void>;

export type ConfigureDestinationInput = {
  provider: AdvertisingProvider;
  externalId: string;
  displayName?: string | null;
  accessToken?: string | null;
  config: ConversionDestinationConfig;
};
