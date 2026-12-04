import { describe, expect, it } from 'vitest';
import {
  INTEGRATION_PROVIDERS,
  syncRunQuerySchema,
} from '../../../src/modules/integrations/integration.schema.js';

describe('integration provider schema', () => {
  it('includes TikTok as a first-class integration provider', () => {
    expect(INTEGRATION_PROVIDERS).toContain('TIKTOK');
    expect(syncRunQuerySchema.parse({ provider: 'TIKTOK' })).toEqual({
      provider: 'TIKTOK',
      limit: 25,
    });
  });

  it('includes Google Ads so its syncs appear in sync history', () => {
    expect(syncRunQuerySchema.parse({ provider: 'GOOGLE_ADS' }).provider).toBe('GOOGLE_ADS');
  });

  it('rejects unknown providers', () => {
    expect(() => syncRunQuerySchema.parse({ provider: 'SNAPCHAT' })).toThrow();
  });
});
