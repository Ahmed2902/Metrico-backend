import { CanonicalCreativeVideoRetentionService } from '../../analytics-core/creative-retention/canonical-creative-video-retention.service.js';
import { CanonicalIntelligenceRepository } from '../read/canonical-intelligence.repository.js';
import { IntelligenceAdSetReadRepository } from '../read/intelligence-adset.read.repository.js';
import { IntelligenceAttributionHealthReadRepository } from '../read/intelligence-attribution-health.read.repository.js';
import { IntelligenceCommerceHealthReadRepository } from '../read/intelligence-commerce-health.read.repository.js';
import { IntelligenceCommerceReadRepository } from '../read/intelligence-commerce.read.repository.js';
import { IntelligenceContextReadRepository } from '../../analytics-core/read/intelligence-context.read.repository.js';
import { IntelligenceService } from './intelligence.service.js';
import { IntelligenceSharedExposureReadRepository } from '../read/intelligence-shared-exposure.read.repository.js';
import { IntelligenceStorefrontReadRepository } from '../read/intelligence-storefront.read.repository.js';

/** Production runtime: canonical paid-media evidence with current compatibility DTOs. */
export const intelligenceRuntimeService = new IntelligenceService(
  new CanonicalIntelligenceRepository(),
  new IntelligenceCommerceReadRepository(),
  new IntelligenceSharedExposureReadRepository(),
  new IntelligenceContextReadRepository(),
  new IntelligenceStorefrontReadRepository(),
  new IntelligenceCommerceHealthReadRepository(),
  new CanonicalCreativeVideoRetentionService(),
  new IntelligenceAdSetReadRepository(),
  new IntelligenceAttributionHealthReadRepository(),
);
