import { afterEach, expect, it, vi } from 'vitest';
import { deliverMakeMeta } from '../../../src/modules/automation/make.capi.js';
import { makeMetaService } from '../../../src/modules/automation/make.service.js';
import { AppError } from '../../../src/errors/app-error.js';
import type { DeliveryClaim } from '../../../src/modules/conversion-delivery/conversion-delivery.types.js';
import type { MakeMetaConnection } from '../../../src/generated/prisma/client.js';

afterEach(() => vi.restoreAllMocks());
const claim = {
  storeId: 'merchant-a',
  eventName: 'PAGE_VIEW',
  eventKey: 'stable-a',
  eventAt: new Date(),
  eventSourceUrl: 'https://merchant-a.test/products/a',
  clickId: 'click',
  match: { userAgent: 'Browser/1' },
  destination: { externalId: '111' },
} as unknown as DeliveryClaim;
function fixture() {
  const connection = {
    storeId: 'merchant-a',
    revision: 'revision-a',
    capiEnabled: true,
    verifiedAt: new Date(),
    capiTestedAt: new Date(),
    pixelId: '111',
    capiScenarioId: 222,
    dailyEventLimit: 100,
  } as MakeMetaConnection;
  const run = vi
    .fn()
    .mockResolvedValue({ event_id: 'stable-a', events_received: 1, fbtrace_id: 'meta-receipt' });
  vi.spyOn(makeMetaService, 'connection').mockResolvedValue(connection);
  vi.spyOn(makeMetaService, 'verifyScenario').mockResolvedValue({
    connectionId: 333,
    pixelId: '111',
    accountId: '',
    businessId: '',
    fingerprint: 'f',
    active: true,
  });
  vi.spyOn(makeMetaService, 'reserve').mockResolvedValue(undefined);
  vi.spyOn(makeMetaService, 'client').mockReturnValue({ run } as unknown as ReturnType<
    typeof makeMetaService.client
  >);
  return { connection, run };
}
it('dispatches only to the current merchant scenario and performs the last consent/dispatch check once', async () => {
  const { run } = fixture(),
    beforeSend = vi.fn().mockResolvedValue(undefined);
  expect(await deliverMakeMeta(claim, beforeSend)).toEqual({ providerRequestId: 'meta-receipt' });
  expect(beforeSend).toHaveBeenCalledTimes(1);
  expect(makeMetaService.reserve).toHaveBeenCalledWith('merchant-a', 'capi', 100);
  expect(run).toHaveBeenCalledExactlyOnceWith(
    222,
    expect.objectContaining({ event_id: 'stable-a', mode: 'LIVE' }),
  );
});
it('does not release event data when the merchant disconnects during configuration reads', async () => {
  const { connection, run } = fixture();
  vi.mocked(makeMetaService.connection)
    .mockResolvedValueOnce(connection)
    .mockResolvedValueOnce({ ...connection, revision: 'revoked', capiEnabled: false });
  await expect(deliverMakeMeta(claim, vi.fn())).rejects.toThrow(/disconnected or changed/);
  expect(run).not.toHaveBeenCalled();
});
it('stops before remote configuration reads or a scenario execution when the daily budget is exhausted', async () => {
  const { run } = fixture();
  vi.mocked(makeMetaService.reserve).mockRejectedValue(
    new AppError('Daily limit', 429, 'MAKE_DAILY_LIMIT'),
  );
  await expect(deliverMakeMeta(claim, vi.fn())).rejects.toMatchObject({
    providerCode: 'MAKE_DAILY_LIMIT',
    retryable: true,
  });
  expect(makeMetaService.verifyScenario).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});
