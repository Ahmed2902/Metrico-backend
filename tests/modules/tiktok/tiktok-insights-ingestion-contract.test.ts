import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const service = readFileSync(
  'src/modules/tiktok/insights/tiktok-insights.service.ts',
  'utf8',
);
const repository = readFileSync(
  'src/modules/tiktok/insights/tiktok-insights.repository.ts',
  'utf8',
);
const bulkWriter = readFileSync(
  'src/modules/tiktok/insights/tiktok-insights-postgres-bulk-upsert.ts',
  'utf8',
);

describe('TikTok insights ingestion contract', () => {
  it('bulk-resolves ads and persists each bounded batch set-wise', () => {
    expect(repository).toContain('tiktokAdId: { in: externalAdIds }');
    expect(service).toContain('this.repository.findLocalAds(advertiser.id, externalAdIds)');
    expect(service).toContain('INSIGHT_WRITE_BATCH_SIZE = 100');
    expect(service).toContain('this.repository.upsertInsights(batch)');
    expect(service).not.toContain('this.adsRepository.getAd(');
    expect(service).not.toContain('this.repository.upsertInsight({');
    expect(repository).toContain('bulkUpsertTikTokInsights(tx, inputs)');
    expect(bulkWriter).toContain('jsonb_to_recordset');
    expect(bulkWriter).toContain('ON CONFLICT ("insightKey") DO UPDATE');
    expect(bulkWriter).toContain('ON CONFLICT ("metricKey") DO UPDATE');
    expect(bulkWriter).toContain('FROM native');
  });

  it('takes the sales value through the check against TikTok’s own return, and keeps what was sent', () => {
    expect(service).toContain('conversionValue: completePaymentValue(metrics)');
    expect(service).toContain("'total_complete_payment_rate'");
    expect(bulkWriter).toContain('metrics: input.metricsJson ?? null');
  });
});
