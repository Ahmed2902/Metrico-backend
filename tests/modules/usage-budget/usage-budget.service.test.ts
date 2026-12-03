import { describe, expect, it, vi } from 'vitest';

import type { UsageBudgetRepository } from '../../../src/modules/usage-budget/usage-budget.repository.js';
import {
  runAsWebhookReconciliation,
  UsageBudgetService,
} from '../../../src/modules/usage-budget/usage-budget.service.js';

const MB = 1024 * 1024;

function setup(
  usage = { storeBytes: 0, integrationBytes: 0 },
  timeZone: string | null = 'Africa/Cairo',
) {
  const repository = {
    storeTimezone: vi.fn().mockResolvedValue(timeZone),
    usage: vi.fn().mockResolvedValue(usage),
    record: vi.fn().mockResolvedValue({}),
    usageByProvider: vi.fn().mockResolvedValue([]),
  } as unknown as UsageBudgetRepository;
  return { service: new UsageBudgetService(repository), repository };
}

describe('UsageBudgetService', () => {
  it('admits a read with budget left', async () => {
    const { service } = setup();
    await expect(service.assertAdmitted('s1', 'META', MB)).resolves.toBeUndefined();
  });

  it('pauses only the integration that hit its 25 MB cap', async () => {
    const { service } = setup({ storeBytes: 30 * MB, integrationBytes: 25 * MB });
    await expect(service.assertAdmitted('s1', 'META', 1)).rejects.toMatchObject({
      statusCode: 429,
      code: 'PROVIDER_BUDGET_PAUSED',
      details: expect.objectContaining({ reason: 'INTEGRATION_CAP' }),
    });
  });

  it('keeps the 10 MB webhook reserve from scheduled reads but not from webhook reconciliation', async () => {
    const { service } = setup({ storeBytes: 95 * MB, integrationBytes: 5 * MB });
    await expect(service.assertAdmitted('s1', 'TIKTOK', MB)).rejects.toMatchObject({
      details: expect.objectContaining({ reason: 'WEBHOOK_RESERVE' }),
    });
    await expect(
      runAsWebhookReconciliation(() => service.assertAdmitted('s1', 'TIKTOK', MB)),
    ).resolves.toBeUndefined();
  });

  it('never exceeds the store cap even for webhook reconciliation', async () => {
    const { service } = setup({ storeBytes: 100 * MB, integrationBytes: 1 * MB });
    await expect(
      runAsWebhookReconciliation(() => service.assertAdmitted('s1', 'META', 1)),
    ).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'STORE_CAP' }) });
  });

  it('fails open when the ledger is unavailable', async () => {
    const { service, repository } = setup();
    (repository.usage as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('db down'));
    await expect(service.assertAdmitted('s1', 'META')).resolves.toBeUndefined();
  });

  it('charges response bytes to the calling integration and day', async () => {
    const { service, repository } = setup();
    await service.record('s1', 'META', 'x'.repeat(1000));
    expect(repository.record).toHaveBeenCalledWith(
      's1',
      'META',
      expect.any(String),
      1000,
      'PROVIDER_READ',
    );
  });

  it('skips unknown stores and empty responses', async () => {
    const { service, repository } = setup(undefined, null);
    await service.record('missing', 'META', 'abc');
    await service.record('s1', 'META', '');
    expect(repository.record).not.toHaveBeenCalled();
  });

  it('reports Supabase usage as Unknown', async () => {
    const { service } = setup();
    expect((await service.todayByProvider('s1')).supabase.status).toBe('UNKNOWN');
  });
});
